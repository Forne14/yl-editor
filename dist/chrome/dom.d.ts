type Attributes = Record<string, string | boolean | undefined>;
type Child = Node | string | null | undefined | false;
/** Adds chrome classes to a host element, remembering whether its class attribute was the host's. */
export declare function addHostClass(node: Element, ...names: string[]): void;
/** Takes chrome classes back off a host element; the class attribute goes too if the chrome made it and it is empty. */
export declare function removeHostClass(node: Element, ...names: string[]): void;
export declare function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, attributes?: Attributes, children?: readonly Child[]): HTMLElementTagNameMap[Tag];
export declare function button(label: string, onClick: (event: MouseEvent) => void, variant?: "primary" | "danger" | "ghost", attributes?: Attributes): HTMLButtonElement;
/** Collects teardown callbacks so `destroy()` can prove it removed every listener it added. */
export declare class Disposer {
    private readonly callbacks;
    listen<Target extends EventTarget>(target: Target, type: string, handler: (event: Event) => void, options?: AddEventListenerOptions): void;
    add(callback: () => void): void;
    dispose(): void;
}
export declare function uniqueId(prefix: string): string;
/** A `_key` id, as docs/paths.md defines it: the one copy the browser bundle uses. */
export declare const KEY_ID = "[A-Za-z0-9_-]+";
/** Whether `value` is a `_key` the paths accept: a string of the id alphabet, and not a name they refuse. */
export declare function isItemKey(value: unknown): value is string;
/**
 * Reads a value at a path (`a.b.0.c`, `items[_key=abc].title`; see docs/paths.md), own properties only, so a key
 * like `__proto__` never walks the prototype. Not `getAt` from src/path.ts: that module pulls zod in at runtime, and
 * the island stays free of it.
 */
export declare function valueAtPath(root: unknown, path: string): unknown;
export {};
//# sourceMappingURL=dom.d.ts.map