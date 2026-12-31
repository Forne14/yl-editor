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
// - Only a fresh press removes or leaves the input: a held key's repeats land wherever focus has moved, so a repeated
//   Delete or Backspace on a chip is swallowed (handled, nothing removed) and a repeated Backspace in the empty input
//   stays there. Arrows repeat as usual.
// - Tags are unique and never blank; typing adds them in the order typed. The core never reorders them.
//
// The table: one row per event and situation, as `tags-core.test.ts` names them. n is the number of tags, i the chip
// the event is on. "·" is no change and no effect, and the key is not handled.
//
// | Event                               | Situation           | Next state                 | Effects               |
// | ----------------------------------- | ------------------- | -------------------------- | --------------------- |
// | ← or ↑ on chip i                    | i > 0               | active i-1                 | focus chip i-1        |
// | ← or ↑ on chip i                    | i = 0               | active 0                   | focus chip 0          |
// | → or ↓ on chip i                    | i < n-1             | active i+1                 | focus chip i+1        |
// | → or ↓ on chip i                    | i = n-1             | active n-1                 | focus chip n-1        |
// | Home on chip i                      |                     | active 0                   | focus chip 0          |
// | End on chip i                       |                     | active n-1                 | focus chip n-1        |
// | Delete or Backspace on chip i       | i < n-1             | tag i gone, active i       | announce, focus chip i (the next) |
// | Delete or Backspace on chip i       | i = n-1, n > 1      | tag i gone, active i-1     | announce, focus chip i-1 (the previous) |
// | Delete or Backspace on chip i       | n = 1               | no tags, active 0          | announce, focus input |
// | Delete or Backspace on chip i       | with a modifier     | ·                          | ·                     |
// | Delete or Backspace on chip i       | a repeat (held)     | no change                  | none (handled)        |
// | Enter, Esc, Tab or a letter on chip |                     | ·                          | ·                     |
// | any key on chip i                   | i ≥ n (gone)        | ·                          | ·                     |
// | Backspace in the input              | empty, n > 0        | active n-1                 | focus chip n-1        |
// | Backspace in the input              | empty, n = 0        | ·                          | ·                     |
// | Backspace in the input              | has text            | ·                          | ·                     |
// | Backspace in the input              | with a modifier     | ·                          | ·                     |
// | Backspace in the input              | a repeat (held)     | ·                          | ·                     |
// | Delete in the input                 |                     | ·                          | ·                     |
// | Enter in the input                  | with a modifier or composing | ·                 | ·                     |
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
export function initialTags(tags) {
    return { tags, active: 0 };
}
/** Splits `value` on commas: each trimmed, non-blank part before the last comma not already a tag is added. */
export function absorb(tags, value) {
    const parts = value.split(",");
    const remainder = parts.pop() ?? "";
    const next = [...tags];
    for (const part of parts.map((text) => text.trim()))
        if (part && !next.includes(part))
            next.push(part);
    return { tags: next.length === tags.length ? tags : next, remainder };
}
/** The list a commit writes: the tags, plus whatever is still typed in the input. */
export function readTags(state, inputValue) {
    return [...absorb(state.tags, `${inputValue},`).tags];
}
const NOTHING = (state) => ({ state, effects: [], handled: false });
const focusChip = (state, index) => {
    const active = Math.min(Math.max(index, 0), state.tags.length - 1);
    return { state: { ...state, active }, effects: [{ type: "focusChip", index: active }], handled: true };
};
/** Takes tag `index` out. `active` stays on the chip it named, or the nearest one left if that was the chip removed. */
function without(state, index) {
    const tags = state.tags.filter((_, n) => n !== index);
    const active = state.active > index ? state.active - 1 : state.active;
    return { tags, active: Math.max(0, Math.min(active, tags.length - 1)) };
}
export function stepTags(state, event) {
    const count = state.tags.length;
    switch (event.type) {
        case "chipKey": {
            const { index, key } = event;
            if (index < 0 || index >= count || event.modified)
                return NOTHING(state);
            // Each chip is its own grid row, so ↑ and ↓ move as ← and → do.
            if (key === "ArrowLeft" || key === "ArrowUp")
                return focusChip(state, index - 1);
            if (key === "ArrowRight" || key === "ArrowDown")
                return focusChip(state, index + 1);
            if (key === "Home")
                return focusChip(state, 0);
            if (key === "End")
                return focusChip(state, count - 1);
            if (key !== "Delete" && key !== "Backspace")
                return NOTHING(state);
            if (event.repeat)
                return { state, effects: [], handled: true };
            // Focus to the next chip, else the previous, else the input.
            const tag = state.tags[index] ?? "";
            const rest = without(state, index);
            if (rest.tags.length === 0) {
                return { state: rest, effects: [{ type: "announceRemoved", tag }, { type: "focusInput" }], handled: true };
            }
            const next = Math.min(index, rest.tags.length - 1);
            return {
                state: { ...rest, active: next },
                effects: [
                    { type: "announceRemoved", tag },
                    { type: "focusChip", index: next },
                ],
                handled: true,
            };
        }
        case "inputKey": {
            // A modified Enter, or one confirming an IME composition (`modified` carries isComposing), is the browser's.
            if (event.key === "Enter" && event.modified)
                return NOTHING(state);
            if (event.key === "Enter") {
                if (!event.value.trim())
                    return { state, effects: [{ type: "commit" }], handled: true };
                const { tags, remainder } = absorb(state.tags, `${event.value},`);
                return { state: { ...state, tags }, effects: [{ type: "setInput", value: remainder }], handled: true };
            }
            if (event.key === "Backspace" && event.value === "" && !event.modified && !event.repeat && count > 0) {
                return focusChip(state, count - 1);
            }
            return NOTHING(state);
        }
        case "typed": {
            if (!event.value.includes(","))
                return NOTHING(state);
            const { tags, remainder } = absorb(state.tags, event.value);
            return { state: { ...state, tags }, effects: [{ type: "setInput", value: remainder }], handled: false };
        }
        case "removeClick": {
            if (event.index < 0 || event.index >= count)
                return NOTHING(state);
            const tag = state.tags[event.index] ?? "";
            return {
                state: without(state, event.index),
                effects: [{ type: "announceRemoved", tag }, { type: "focusInput" }],
                handled: false,
            };
        }
        case "chipFocus":
            if (event.index < 0 || event.index >= count || event.index === state.active)
                return NOTHING(state);
            return { state: { ...state, active: event.index }, effects: [], handled: false };
    }
}
//# sourceMappingURL=tags-core.js.map