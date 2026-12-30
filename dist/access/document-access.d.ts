import { type Atom } from "./atoms.ts";
import type { Access, MaybePromise } from "../types.ts";
/** Which atom gates editing and publishing each document type. */
export interface DocumentAccessMap {
    [documentType: string]: {
        edit: Atom;
        publish: Atom;
    };
}
/**
 * Options of `documentAccess`: how to read the signed-in person's atoms from `locals`, and which atoms gate each
 * document type.
 */
export interface DocumentAccessOptions {
    /** The signed-in actor's resolved atoms, or null when nobody is signed in. */
    atomsOf: (locals: unknown) => MaybePromise<ReadonlySet<Atom> | null>;
    map: DocumentAccessMap;
}
/**
 * Adapts atoms to the package's `Access` seam. Fails closed: nobody signed in, or a document type with no mapping,
 * is denied. Every mapped atom is parsed up front, so a typo throws `AtomError` at start-up rather than denying
 * quietly at request time.
 *
 * @example
 * ```ts
 * import { documentAccess } from "@yl/editor/access";
 *
 * export const access = documentAccess({
 *   atomsOf: (locals) => (locals as Session | null)?.atoms ?? null, // null: nobody signed in
 *   map: {
 *     page: { edit: "pages.edit", publish: "pages.publish" },
 *   },
 * });
 * ```
 * @see docs/access.md → Documents: `documentAccess`
 */
export declare function documentAccess(options: DocumentAccessOptions): Access;
//# sourceMappingURL=document-access.d.ts.map