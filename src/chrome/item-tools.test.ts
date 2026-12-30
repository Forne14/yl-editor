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

describe("a press must begin in the toolbar (T11)", () => {
  let answers: boolean[];
  /** A list whose last button asks the shell, as the list's own buttons do. */
  const asking = () => {
    const list = build(2);
    tools.register(list);
    answers = [];
    const button = item(list, 1).querySelector("[tabindex='0']") as HTMLButtonElement;
    button.addEventListener("click", (event) => answers.push(tools.mayPress(event, item(list, 1))));
    return { list, button };
  };
  /** A pointer's click: `detail` counts its presses. A key's, and `click()`'s, is 0. */
  const click = (target: Element, pointerId?: number) => {
    const init = { bubbles: true, cancelable: true, detail: 1 };
    // Without an id, an engine whose click is a plain MouseEvent.
    target.dispatchEvent(
      pointerId === undefined ? new MouseEvent("click", init) : new PointerEvent("click", { ...init, pointerId }),
    );
  };

  test.each([
    ["a tap", "touch", ["pointerdown"]],
    ["a hoverless pen", "pen", ["pointerover", "pointerdown"]],
  ] as const)(
    "%s in the gap brings the toolbar up and presses nothing in it; the next one does",
    (_name, type, events) => {
      const { list, button } = asking();
      for (const event of events) pointer(event, list.element, 210, 105, { pointerType: type });
      expect(active()).toEqual([item(list, 1)]);
      click(button);
      pointer("pointerdown", button, 210, 105, { pointerType: type });
      click(button);
      expect(answers).toEqual([false, true]);
    },
  );

  test("the press is forgotten once its click has come, wherever that was", () => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105);
    click(list.element);
    click(button);
    expect(answers).toEqual([true]);
  });

  test("a press with no click of its own never stops a key's click or click()", () => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105);
    button.click();
    expect(answers).toEqual([true]);
    // Nor did that click use the press up: its own still comes.
    click(button);
    expect(answers).toEqual([true, false]);
  });

  test.each([1, 2])("a press of button %i is never recorded: its click is another event", (which) => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105, { button: which });
    click(button);
    expect(answers).toEqual([true]);
  });

  test("a key forgets a press whose click never came", () => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105);
    key("Tab");
    click(button);
    expect(answers).toEqual([true]);
  });

  test("a click is judged by its own pointer's press, whichever pressed last", () => {
    const { list, button } = asking();
    pointer("pointerdown", button, 210, 105, { pointerId: 5, pointerType: "touch", isPrimary: true });
    pointer("pointerdown", list.element, 210, 105, { pointerId: 1, isPrimary: true });
    click(button, 5);
    click(button, 1);
    expect(answers).toEqual([true, false]);
  });

  test.each([undefined, 0, -1])("a click with no usable id (%s) is judged by the last press", (id) => {
    const { list, button } = asking();
    pointer("pointerdown", button, 210, 105, { pointerId: 5, pointerType: "touch", isPrimary: true });
    pointer("pointerdown", list.element, 210, 105, { pointerId: 1, isPrimary: true });
    click(button, id);
    expect(answers).toEqual([false]);
  });

  test("a click whose own pointer never pressed acts", () => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105, { pointerId: 1, isPrimary: true });
    click(button, 9);
    expect(answers).toEqual([true]);
  });

  test("bounded: a primary press forgets the older ones of its pointer type, and only those", () => {
    const { list, button } = asking();
    const press = (target: Element, pointerId: number, pointerType: string, isPrimary = true) =>
      pointer("pointerdown", target, 210, 105, { pointerId, pointerType, isPrimary });
    press(list.element, 1, "mouse");
    press(list.element, 5, "touch");
    press(button, 6, "touch");
    // A second finger, down with the first: both are kept.
    press(button, 7, "touch", false);
    for (const id of [5, 6, 7, 1]) click(button, id);
    expect(answers).toEqual([true, true, true, false]);
    // And each went with its click: nothing is left to judge by.
    click(button);
    expect(answers.at(-1)).toBe(true);
  });

  test("a cancelled press is forgotten", () => {
    const { list, button } = asking();
    pointer("pointerdown", list.element, 210, 105, { pointerId: 7 });
    pointer("pointercancel", list.element, 210, 105, { pointerId: 8 });
    click(button);
    pointer("pointerdown", list.element, 210, 105, { pointerId: 7 });
    pointer("pointercancel", list.element, 210, 105, { pointerId: 7 });
    click(button);
    expect(answers).toEqual([false, true]);
  });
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
