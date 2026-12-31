export interface TagsState {
    readonly tags: readonly string[];
    /** The chip with tabindex="0": the one Tab lands on. 0 when there are no tags. */
    readonly active: number;
}
export type TagsEvent = 
/** A key on chip `index`. `modified`: Ctrl, Alt or Meta was held, or an IME composition is under way. */
{
    type: "chipKey";
    index: number;
    key: string;
    modified: boolean;
    repeat?: boolean;
}
/** A key in the Add tag input, with the input's value before the key acts. */
 | {
    type: "inputKey";
    key: string;
    value: string;
    modified: boolean;
    repeat?: boolean;
}
/** The input's value after the editor typed or pasted. */
 | {
    type: "typed";
    value: string;
}
/** A click or tap on chip `index`'s ×. */
 | {
    type: "removeClick";
    index: number;
}
/** Chip `index` took focus (Tab, a click on the chip, or the shell's own focus effect). */
 | {
    type: "chipFocus";
    index: number;
};
export type TagsEffect = {
    type: "focusChip";
    index: number;
} | {
    type: "focusInput";
} | {
    type: "announceRemoved";
    tag: string;
} | {
    type: "setInput";
    value: string;
} | {
    type: "commit";
};
export interface TagsStep {
    state: TagsState;
    effects: TagsEffect[];
    /** The shell prevents the key's default action. */
    handled: boolean;
}
export declare function initialTags(tags: readonly string[]): TagsState;
/** Splits `value` on commas: each trimmed, non-blank part before the last comma not already a tag is added. */
export declare function absorb(tags: readonly string[], value: string): {
    tags: readonly string[];
    remainder: string;
};
/** The list a commit writes: the tags, plus whatever is still typed in the input. */
export declare function readTags(state: TagsState, inputValue: string): string[];
export declare function stepTags(state: TagsState, event: TagsEvent): TagsStep;
//# sourceMappingURL=tags-core.d.ts.map