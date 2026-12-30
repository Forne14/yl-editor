// @vitest-environment happy-dom
// The shell of the item toolbars (#105): one test per kind of effect and per kind of thing it reads. The rules are
// item-tools-core.test.ts's; real pointers, focus and layout are e2e/item-tools.spec.ts's (happy-dom has no layout, so
// every box here is given).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createItemTools, type ItemTools, type ItemToolsList } from "./item-tools.ts";

type Box = [left: number, top: number, width: number, height: number];

let tools: ItemTools;
let taken: boolean;
let reads: Element[];
let hover: { matches: boolean; change: () => void; listeners: Set<() => void> };

const at = (node: Element, box: Box) => {
  node.getBoundingClientRect = () => {
    reads.push(node);
    return new DOMRect(...box);
  };
};

/** A list of `count` items in a column of 300 × 100 cells from `top`, each with a toolbar at the right of its top edge. */
function build(count: number, top = 0): ItemToolsList {
  const element = document.createElement("ul");
  const cells = Array.from({ length: count }, (_, index) => {
    const y = top + index * 100;
    const item = document.createElement("li");
    item.innerHTML = `<div class="bar"><button class="cms-item__chip"></button><button tabindex="-1"></button><button tabindex="0"></button></div><p tabindex="0">text</p><span class="band"></span>`;
    const [bar, , band] = [...item.children] as HTMLElement[];
    at(item, [10, y + 20, 280, 60]);
    at(band as HTMLElement, [0, y, 300, 100]);
    at(bar as HTMLElement, [200, y - 22, 100, 44]);
    element.append(item);
    return { element: item, band: band as HTMLElement, tools: bar as HTMLElement };
  });
  document.body.append(element);
  return { element, cells, closeOpen: () => undefined };
}

const item = (list: ItemToolsList, index: number) => list.cells[index]?.element as HTMLElement;
const text = (list: ItemToolsList, index: number) => item(list, index).querySelector("p") as HTMLElement;
const active = () => [...document.querySelectorAll("[data-cms-active]")];

const pointer = (type: string, target: EventTarget, x: number, y: number, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerType: "mouse",
      ...init,
    }),
  );
const key = (name: string, target: EventTarget = document.body) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  taken = false;
  reads = [];
  const listeners = new Set<() => void>();
  hover = { matches: true, listeners, change: () => listeners.forEach((run) => run()) };
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === "(hover: hover)" ? hover.matches : !hover.matches;
    },
    addEventListener: (_type: string, run: () => void) => listeners.add(run),
    removeEventListener: (_type: string, run: () => void) => listeners.delete(run),
  }));
  tools = createItemTools({ escapeTaken: () => taken });
  tools.edit();
});

afterEach(() => {
  tools.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the attribute", () => {
  test("is on one item in the mount, across its lists, and moves with the pointer", () => {
    const one = build(2);
    const two = build(1, 500);
    tools.register(one);
    tools.register(two);
    pointer("pointermove", text(one, 1), 20, 150);
    expect(active()).toEqual([item(one, 1)]);
    pointer("pointerover", text(two, 0), 20, 550);
    expect(active()).toEqual([item(two, 0)]);
    pointer("pointermove", document.body, 900, 900);
    expect(active()).toEqual([]);
  });

  test("a list dressed again on the same elements has it back before its register returns", () => {
    const list = build(2);
    const release = tools.register(list);
    pointer("pointermove", text(list, 1), 20, 150);
    release();
    expect(active()).toEqual([]);
    tools.register(list);
    expect(active()).toEqual([item(list, 1)]);
  });

  test("a release that isn't followed by a dressing lets the item go: its element coming back later isn't hovered", async () => {
    const list = build(1);
    const release = tools.register(list);
    pointer("pointermove", text(list, 0), 20, 50);
    release();
    await Promise.resolve();
    tools.register(list);
    expect(active()).toEqual([]);
  });

  test("Done and destroy give the markup back exactly, and later calls and events do nothing", () => {
    const list = build(2);
    const before = document.body.innerHTML;
    const release = tools.register(list);
    pointer("pointermove", text(list, 1), 20, 150);
    expect(document.body.innerHTML).not.toBe(before);
    tools.done();
    expect(document.body.innerHTML).toBe(before);
    pointer("pointermove", text(list, 0), 20, 50);
    expect(document.body.innerHTML).toBe(before);
    release();
    tools.destroy();
    tools.edit();
    tools.register(list)();
    tools.register(list);
    tools.dragStart(item(list, 0));
    tools.dragEnd("mouse");
    tools.opened(item(list, 0));
    pointer("pointermove", text(list, 1), 21, 150);
    expect(document.body.innerHTML).toBe(before);
  });
});

describe("what a pointer event finds (T3)", () => {
  test("the cell around an item counts from the list and from what holds the list, never from beside or above it", () => {
    const list = build(2);
    tools.register(list);
    const overlay = document.createElement("div");
    document.body.append(overlay);
    pointer("pointermove", list.element, 5, 105);
    expect(active()).toEqual([item(list, 1)]);
    pointer("pointermove", overlay, 5, 106);
    expect(active()).toEqual([]);
    pointer("pointermove", document.body, 5, 107);
    expect(active()).toEqual([item(list, 1)]);
  });

  test("bounded: no box is read with no cell registered, for an ignored event, or inside the hovered item", () => {
    pointer("pointermove", document.body, 5, 5);
    const near = build(2);
    const far = build(2, 500);
    tools.register(near);
    tools.register(far);
    pointer("pointermove", text(near, 0), 20, 50);
    reads = [];
    pointer("pointermove", text(near, 0), 21, 50);
    pointer("pointermove", document.body, 21, 50);
    pointer("pointermove", near.element, 5, 5, { pointerType: "touch" });
    expect(reads).toEqual([]);
    // In no item: the cells of the list the target is in, once each.
    pointer("pointermove", near.element, 5, 5);
    expect(reads).toEqual(near.cells.map((cell) => cell.band));
  });

  test("only a mouse leaving the document clears it (P2)", () => {
    const list = build(1);
    tools.register(list);
    pointer("pointermove", text(list, 0), 20, 50);
    pointer("pointerout", text(list, 0), 20, 50, { relatedTarget: document.body });
    pointer("pointerout", text(list, 0), 20, 50, { pointerType: "pen" });
    expect(active()).toEqual([item(list, 0)]);
    pointer("pointerout", text(list, 0), 20, 50);
    expect(active()).toEqual([]);
  });
});

describe("the timer (T4)", () => {
  const head = (list: ItemToolsList) => {
    pointer("pointermove", text(list, 1), 150, 104);
    pointer("pointermove", list.element, 170, 95);
  };

  test("one runs while a toolbar is held, and hands over when it fires", () => {
    const list = build(2);
    tools.register(list);
    head(list);
    expect(vi.getTimerCount()).toBe(1);
    pointer("pointermove", list.element, 180, 95);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(299);
    expect(active()).toEqual([item(list, 1)]);
    vi.advanceTimersByTime(1);
    expect(active()).toEqual([item(list, 0)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a scroll anywhere ends the hold at the next pointer event", () => {
    const list = build(2);
    tools.register(list);
    head(list);
    // A scroller's own event doesn't bubble: the shell hears it in capture.
    list.element.dispatchEvent(new Event("scroll"));
    expect(active()).toEqual([item(list, 1)]);
    const removed = vi.spyOn(document, "removeEventListener");
    pointer("pointermove", list.element, 180, 95);
    expect(active()).toEqual([item(list, 0)]);
    // It listens to scroll only while a hold runs.
    expect(removed.mock.calls.map(([type]) => type)).toEqual(["scroll"]);
    removed.mockRestore();
  });

  test.each(["done", "destroy"] as const)("%s clears it", (end) => {
    const list = build(2);
    tools.register(list);
    head(list);
    tools[end]();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("focus and keys (T6, T7)", () => {
  test("focus is read once per task, from the document, and put first", async () => {
    const list = build(2);
    tools.register(list);
    pointer("pointermove", text(list, 1), 20, 150);
    text(list, 1).focus();
    text(list, 0).focus();
    expect(active()).toEqual([item(list, 1)]);
    await Promise.resolve();
    expect(active()).toEqual([item(list, 0)]);
    text(list, 0).blur();
    await Promise.resolve();
    expect(active()).toEqual([item(list, 1)]);
  });

  test("a dressing around the focused element shows it at once", () => {
    const list = build(2);
    text(list, 1).focus();
    tools.register(list);
    expect(active()).toEqual([item(list, 1)]);
  });

  test("Escape is judged before any other handler, isn't prevented or stopped, and asks the mount first", () => {
    const list = build(1);
    tools.register(list);
    pointer("pointermove", text(list, 0), 20, 50);
    taken = true;
    const heard = vi.fn();
    // A handler that ends what used Escape: the shell has asked by then.
    const early = () => {
      taken = false;
      heard();
    };
    document.addEventListener("keydown", early, true);
    expect(key("Escape").defaultPrevented).toBe(false);
    expect(active()).toEqual([item(list, 0)]);
    key("Escape");
    expect(active()).toEqual([]);
    expect(heard).toHaveBeenCalledTimes(2);
    document.removeEventListener("keydown", early, true);
  });

  test("a host that stops keys and pointer events in capture doesn't blind it", () => {
    const list = build(2);
    tools.register(list);
    const stop = (event: Event) => event.stopPropagation();
    list.element.addEventListener("pointermove", stop, true);
    list.element.addEventListener("keydown", stop, true);
    text(list, 0).focus();
    pointer("pointermove", text(list, 1), 20, 150);
    expect(active()).toEqual([item(list, 1)]);
    key("a", text(list, 0));
    expect(active()).toEqual([item(list, 0)]);
  });
});

test("a drag keeps its item active whatever the pointer is over (T8)", () => {
  const list = build(2);
  tools.register(list);
  tools.dragStart(item(list, 0));
  pointer("pointermove", text(list, 1), 20, 150);
  expect(active()).toEqual([item(list, 0)]);
  tools.dragEnd("mouse");
  expect(active()).toEqual([item(list, 0)]);
  pointer("pointermove", text(list, 1), 21, 150);
  expect(active()).toEqual([item(list, 1)]);
});

test("a click on a toolbar button is refused when its press only brought the toolbar up, and accepted when it began there (T11)", () => {
  const list = build(2);
  tools.register(list);
  const button = item(list, 1).querySelector("[tabindex='0']") as HTMLButtonElement;
  const answers: boolean[] = [];
  // Asks the shell, as the list's own buttons do.
  button.addEventListener("click", (event) => answers.push(tools.mayPress(event, item(list, 1))));
  const pen = { pointerId: 7, pointerType: "pen", isPrimary: true };
  const click = () =>
    button.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, detail: 1, ...pen }));
  // A hoverless pen: it comes over the gap and presses there in one go.
  pointer("pointerover", list.element, 210, 105, pen);
  pointer("pointerdown", list.element, 210, 105, pen);
  expect(active()).toEqual([item(list, 1)]);
  click();
  pointer("pointerdown", button, 210, 105, pen);
  click();
  expect(answers).toEqual([false, true]);
});

test.each([
  ["its cancel", {}, (list: ItemToolsList) => pointer("pointercancel", list.element, 5, 5)],
  ["a key", {}, () => key("Shift")],
  ["Done", {}, () => (tools.done(), tools.edit())],
  ["nothing, when another button pressed", { button: 2 }, () => undefined],
])("a press elsewhere is forgotten by %s, so a later click acts (T11's wiring)", (_name, init, forget) => {
  const list = build(1);
  tools.register(list);
  const button = item(list, 0).querySelector("[tabindex='0']") as HTMLElement;
  const answers: boolean[] = [];
  button.addEventListener("click", (event) => answers.push(tools.mayPress(event, item(list, 0))));
  pointer("pointerdown", list.element, 5, 5, init);
  forget(list);
  // No pointer id: judged by the last press still kept.
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(answers).toEqual([true]);
});

test("each pointer's id, type and rank reach the press rule (T11's wiring)", () => {
  const list = build(1);
  tools.register(list);
  const button = item(list, 0).querySelector("[tabindex='0']") as HTMLElement;
  const answers: boolean[] = [];
  button.addEventListener("click", (event) => answers.push(tools.mayPress(event, item(list, 0))));
  const click = (pointerId: number) =>
    button.dispatchEvent(new PointerEvent("click", { bubbles: true, detail: 1, pointerId }));
  const press = (target: Element, pointerId: number, pointerType: string, isPrimary: boolean) =>
    pointer("pointerdown", target, 5, 5, { pointerId, pointerType, isPrimary });
  // A mouse elsewhere, a finger on the button, a second finger elsewhere: each click is its own pointer's.
  press(list.element, 1, "mouse", true);
  press(button, 5, "touch", true);
  press(list.element, 6, "touch", false);
  click(5);
  click(1);
  // The next primary finger forgets the second one, so its late click is no longer refused.
  press(button, 7, "touch", true);
  click(6);
  expect(answers).toEqual([true, false, true]);
});

test("hover starting to match moves focus from a chip to its toolbar's Tab stop (P13)", () => {
  hover.matches = false;
  const list = build(1);
  tools.register(list);
  item(list, 0).querySelector<HTMLElement>(".cms-item__chip")?.focus();
  hover.matches = true;
  hover.change();
  expect(document.activeElement).toBe(item(list, 0).querySelector("[tabindex='0']"));
});

test("a refresh finds the hovered item again from the last target and point (P6)", () => {
  const list = build(2);
  const release = tools.register(list);
  tools.undress();
  release();
  pointer("pointermove", list.element, 5, 105);
  tools.register(list);
  expect(active()).toEqual([]);
  tools.dressed();
  expect(active()).toEqual([item(list, 1)]);
});

describe("a refresh whose last target it removed: a toolbar button (P6)", () => {
  /** The pointer on the second item's toolbar button, then a refresh that dresses the list with new toolbars. */
  const refreshed = (leave: boolean) => {
    const list = build(2);
    const release = tools.register(list);
    const old = list.cells[1]?.tools as HTMLElement;
    pointer("pointermove", old.lastElementChild as Element, 210, 95);
    expect(active()).toEqual([item(list, 1)]);
    if (leave) pointer("pointerout", old, 210, 95);
    tools.undress();
    release();
    const fresh = old.cloneNode(true) as HTMLElement;
    old.replaceWith(fresh);
    const hit = vi.fn<(x: number, y: number) => Element | null>(() => fresh.lastElementChild);
    document.elementFromPoint = hit;
    tools.register({ ...list, cells: list.cells.map((cell, at) => (at === 1 ? { ...cell, tools: fresh } : cell)) });
    tools.dressed();
    return { list, hit };
  };
  afterEach(() => Reflect.deleteProperty(document, "elementFromPoint"));

  test("what is under the last point now says which item is hovered, from one hit test", () => {
    const { list, hit } = refreshed(false);
    expect(active()).toEqual([item(list, 1)]);
    expect(hit.mock.calls).toEqual([[210, 95]]);
  });

  test("a mouse that has left the document is looked for nowhere", () => {
    const { hit } = refreshed(true);
    expect(active()).toEqual([]);
    expect(hit).not.toHaveBeenCalled();
  });
});

test("every listener it added is gone after destroy", () => {
  tools.destroy();
  const held = new Map<string, number>();
  const spies = [document, window].flatMap((target) => [
    vi.spyOn(target, "addEventListener").mockImplementation((type: string) => {
      held.set(type, (held.get(type) ?? 0) + 1);
    }),
    vi.spyOn(target, "removeEventListener").mockImplementation((type: string) => {
      held.set(type, (held.get(type) ?? 0) - 1);
    }),
  ]);
  const other = createItemTools({ escapeTaken: () => false });
  expect(held.get("pointermove")).toBe(1);
  expect(hover.listeners.size).toBe(1);
  other.destroy();
  expect([...held.values()].every((count) => count === 0)).toBe(true);
  expect(hover.listeners.size).toBe(0);
  for (const spy of spies) spy.mockRestore();
});
