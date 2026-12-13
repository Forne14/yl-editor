// The tags widget's keys and removals as a pure core (#81, Functional Core, Imperative Shell): `stepTags(state, event)
// → { state, effects, handled }`. No DOM, timers or events: effects are plain data. Its shell is `tagsWidget` in
// widgets.ts (key presses, clicks and focus in; chips rendered, focus moved, removals announced out). Spec:
// docs/specs/artefacts/2026-12-compact-chips-r2.html, section 5 and the picks in issue #81 (round 2).
//
// Invariants
// - Roving tab stop: with tags, `active` names a chip (0 ≤ active < tags.length) and that chip alone has
//   tabindex="0"; with none, `active` is 0 and the grid is hidden, so Tab goes to the input.
// - Focus is never lost: every removal moves focus, once, to a chip that exists or to the input. Every other focus
//   effect names a chip that exists, and the chip it names becomes `active`.
// - Every removal announces once (`tagRemoved` with the tag), whether by key or by the ×.
// - Keys the core leaves alone come back `handled: false`, and the shell lets the browser have them: Tab, Esc (the
//   popover cancels), Enter on a chip, letters, and Backspace or Delete with a modifier or while the input has text.
// - Tags are unique and never blank; typing adds them in the order typed. The core never reorders them.
//
// The table: one row per event and situation, as `tags-core.test.ts` names them. n is the number of tags, i the chip
// the event is on. "·" is no change and no effect, and the key is not handled.
//
// | Event                               | Situation           | Next state                 | Effects               |
// | ----------------------------------- | ------------------- | -------------------------- | --------------------- |
// | ← on chip i                         | i > 0               | active i-1                 | focus chip i-1        |
// | ← on chip i                         | i = 0               | active 0                   | focus chip 0          |
// | → on chip i                         | i < n-1             | active i+1                 | focus chip i+1        |
// | → on chip i                         | i = n-1             | active n-1                 | focus chip n-1        |
// | Home on chip i                      |                     | active 0                   | focus chip 0          |
// | End on chip i                       |                     | active n-1                 | focus chip n-1        |
// | Delete or Backspace on chip i       | i < n-1             | tag i gone, active i       | announce, focus chip i (the next) |
// | Delete or Backspace on chip i       | i = n-1, n > 1      | tag i gone, active i-1     | announce, focus chip i-1 (the previous) |
// | Delete or Backspace on chip i       | n = 1               | no tags, active 0          | announce, focus input |
// | Delete or Backspace on chip i       | with a modifier     | ·                          | ·                     |
// | Enter, Esc, Tab or a letter on chip |                     | ·                          | ·                     |
// | any key on chip i                   | i ≥ n (gone)        | ·                          | ·                     |
// | Backspace in the input              | empty, n > 0        | active n-1                 | focus chip n-1        |
// | Backspace in the input              | empty, n = 0        | ·                          | ·                     |
// | Backspace in the input              | has text            | ·                          | ·                     |
// | Backspace in the input              | with a modifier     | ·                          | ·                     |
// | Delete in the input                 |                     | ·                          | ·                     |
// | Enter in the input                  | has text            | the text's tags added      | set input to ""       |
// | Enter in the input                  | blank               | ·                          | commit (handled)      |
// | Esc in the input                    |                     | ·                          | ·                     |
// | typing                              | holds a comma       | each part before the last comma added | set input to the rest |
// | typing                              | no comma            | ·                          | ·                     |
// | click on chip i's ×                 |                     | tag i gone, active kept on its chip, else clamped | announce, focus input |
// | click on chip i's ×                 | i ≥ n (gone)        | ·                          | ·                     |
// | chip i takes focus                  |                     | active i                   | ·                     |
//
// Enter on a chip does nothing, as in the prototype's Try it; Esc anywhere is the popover's (Cancel).

export interface TagsState {
  readonly tags: readonly string[];
  /** The chip with tabindex="0": the one Tab lands on. 0 when there are no tags. */
  readonly active: number;
}

export type TagsEvent =
  /** A key on chip `index`. `modified`: Ctrl, Alt or Meta was held, or an IME composition is under way. */
  | { type: "chipKey"; index: number; key: string; modified: boolean }
  /** A key in the Add tag input, with the input's value before the key acts. */
  | { type: "inputKey"; key: string; value: string; modified: boolean }
  /** The input's value after the editor typed or pasted. */
  | { type: "typed"; value: string }
  /** A click or tap on chip `index`'s ×. */
  | { type: "removeClick"; index: number }
  /** Chip `index` took focus (Tab, a click on the chip, or the shell's own focus effect). */
  | { type: "chipFocus"; index: number };

export type TagsEffect =
  | { type: "focusChip"; index: number }
  | { type: "focusInput" }
  | { type: "announceRemoved"; tag: string }
  | { type: "setInput"; value: string }
  | { type: "commit" };

export interface TagsStep {
  state: TagsState;
  effects: TagsEffect[];
  /** The shell prevents the key's default action. */
  handled: boolean;
}

export function initialTags(tags: readonly string[]): TagsState {
  void tags;
  throw new Error("not implemented");
}

/** Splits `value` on commas: each trimmed, non-blank part before the last comma not already a tag is added. */
export function absorb(tags: readonly string[], value: string): { tags: readonly string[]; remainder: string } {
  void tags;
  void value;
  throw new Error("not implemented");
}

/** The list a commit writes: the tags, plus whatever is still typed in the input. */
export function readTags(state: TagsState, inputValue: string): string[] {
  void state;
  void inputValue;
  throw new Error("not implemented");
}

export function stepTags(state: TagsState, event: TagsEvent): TagsStep {
  void state;
  void event;
  throw new Error("not implemented");
}
