// `mountEditor`: wires the scanned fields, the save queue, the bar, the toast and the sheet together.
//
// Conflict catch-up invariants (#31, review round 5; the field-level rules are at `repaint`):
// - A 409 carries `current` only to a caller `canEdit` allows (handlers.ts). Every chrome write that can meet one:
//   field saves (`Session.flush`), list writes, Discard, Restore and Unpublish (`guarded`), and Publish.
// - With `current`: `guarded` takes it (`Session.catchUp`) and repaints; Publish takes nothing and its review reads the
//   document afresh; a field save holds it as a field conflict.
// - Without it, `guarded` and Publish make one summary read (`catchUpWithoutCurrent`), inside the write's task on the
//   document's chain, never after `destroy()`, never retried. Only a summary saying the caller may not edit is taken
//   (version, `isDraft`, `publishedAt`, access): that caller has no dressed field, open widget or held conflict on the
//   document, so nothing is repainted or re-pointed. A failed read, a missing key or a caller who may edit changes
//   nothing, and the 409 is what the action rejects with, under its usual toast.
// - A field save without `current` is a plain failure (Retry), never a blind take: taking a version there would make
//   the next Retry overwrite another editor's change unseen. Its route is edit-gated, so the caller is owed `current`.
//
// Stacked-list copy and landing invariants (#106, review round 2 of #107; details at "Stacked lists" below):
// - CLAIM. One copy per stacked list id carries `stack`: the one `stackCopy` picks from the markup alone (E5).
//   A record's `nested` is written only by its own attach (`settleNested`), so it always matches the chrome it carries;
//   `stackCopy` reads in-item candidates' status through `nestedNow`, which writes nothing (round 3 finding 2).
// - LANDING. An undo's landing goes to the stack's restored item when the stack holds it (E1). Its announcement and
//   focus go there too unless the undo was pressed in a plain copy (round 2 finding 6, round 3 finding 1): then, as
//   when the stack doesn't hold it, they go to the copy the undo resolved.
// - RELEASE. Dressing the chosen copy first detaches any other copy of the id still carrying `stack`.
//
// Publish readiness invariants (#84; the rules are in readiness-core.ts, the requests in readiness.ts, the sheet's own
// at `openBulk`). Review round 6 of #101 (feat(chrome): publish readiness on the Publish sheet):
// - CLAIMS. Only the open Publish sheet claims checks: `sheetOpened` for its rows. A write (`save`), a catch-up
//   (`took`, or a conflict's summary read that finds a new version), a version-moving refresh, a Discard that keeps the document and a Restore re-ask a listed row.
// - RELEASES. A row not in the sheet owns no ticket. Every way a row leaves goes through the sheet's `drop`, which sends
//   `accessLost`; the sources that make a row leave send it themselves too, before any re-ask: a Discard that deletes
//   the document (never `discard`), a refresh whose summaries omit the key or take publish access, a conflict's
//   summary read (`catchUpWithoutCurrent`) that takes publish access, and a 403 from the check (`forbidden`). The
//   sheet's teardown sends `sheetClosed`, and Done and `destroy()` end the rest.
// - PRESS. A press on the sheet's actions is never lost to a text swap or a moved button: the half-typed date line
//   (blur) and a readiness answer's row redraws, Confirm label and held note wait until the press is over
//   (`unlessPressing`). The guard can't get stuck (review round 7): only a primary press starts one (button 0, a
//   mouse or the primary touch or pen contact), and it ends on pointerup, pointercancel, contextmenu,
//   lostpointercapture or the window's blur, which runs what waited once; teardown ends it too, running nothing.
// - DRESSED (review round 7). A row's Go to field reaches a dressed field only (readiness.ts). Between a refresh's
//   `scan()` and its `dress()` nothing is dressed, so the sheet's rows keep their drawing (`undressed`) until
//   `dress()`'s `sync()` redraws them; Confirm still follows the core meanwhile. `syncRows` checks this when it runs,
//   so a redraw that waited on a press is skipped in the gap too, and Edit sends `edit` only after the dressing
//   (review round 8): no row is drawn from undressed fields.
// - SENT (review round 8). A run sends every row its plan doesn't hold: one asked again after the wait for answers
//   goes too, fail open (the server is the gate), so every listed row is sent, held or reported.
// - BOUNDS. At most one request per listed document (four running), no retry but the editor's; at most
//   three callbacks wait on a press, each run once.
//
// Field marker invariants (#102; the rules are in readiness-core.ts, the policy with every event is
// docs/specs/2026-12-102-field-markers-policy.md):
// - ONE READER. `marksOn` is the only read of what is marked on a field: a dressed, editable field's own marks. The one
//   other read is `api.refresh()`'s, of which documents have marks, to tell the core what became of each. Which field shows
//   `unready` is `record.shown`, decided by `showField` alone; which field the badge is on, and with what, is `badgeOn`,
//   written by `syncBadge` alone.
// - ONE SIGN OR ONE MESSAGE (rule 13). `syncSigns` alone says which fields wear a "!" (signs.ts), always the whole set,
//   from the marks, `record.shown`, `badgeOn` and the stacks as they are then. Whatever changes one of those calls
//   `queueSigns`: `showField` (state), `redrawMarks` (marks), `putBadgeOn` (the message went to another field, or left),
//   a stack's `show`, and `scan` and `rescanWithin` (the fields). Done syncs at once, `destroy()` removes them.
// - NOTHING RE-APPLIES. A field dressed for a marked path is drawn marked by its own dressing (`attachRecord`); a change
//   of marks redraws once, by the core's `redraw` (`redrawMarks`). So a swap, a refresh and an Undo need no step here.
// - TOLD ONCE. Every landing tells the core where it lands: a field save (`saved`), a panel's own write (`repaint` of its
//   paths), a list write (`listWrite`), a publish (`publish`), a Discard (`discardNow`), a Restore (`restoreNow`), another
//   editor's document (`took`), a conflict without one (`catchUpWithoutCurrent`), a 403 (`forbidden`), a refresh. Where
//   the landing also repaints, the core is told first, so the repaint's own state is the last one drawn.
// - GO TO FIELD. Resolve, close the sheet, reveal a stacked item, dispatch: the core draws before it focuses. Not in a
//   refresh's undressed gap (`undressed`).
// - ONE BOX. Where a field is, for the badge, `inView`, the signs, their tracking and Go to field's scroll, is `seenBox`'s
//   to say (media-render.ts), asked at each use and never kept. The veils always cover the image itself (`mediaElement`).
// - ON THE PAGE. The badge is on a connected field; a file's drag counts only while its field is dressed too, since the
//   drop guard isn't told of an undressing.
// - LET GO. Done sends `done` before anything is undressed, and forgets the hover and focus the badge followed.
// - BOUNDS. No timer or request. One sign sync per microtask, however much asked. Two listeners more for the mount's lifetime, both the disposer's: a window resize
//   re-places the badge, and a document mousemove remembers where the pointer is (it draws at most once per Go to field).
import { diffPayloads } from "../diff.js";
import { renderRichText } from "../richtext/render.js";
import { ContentRequestError, createContentClient } from "../http/client.js";
import { Disposer, button, element, isItemKey, uniqueId, valueAtPath } from "./dom.js";
import { Badge, attach, badgeText, describeField, groupByDocument, scanFields, showState, splitAddress, } from "./fields.js";
import { attachList, computedPixels, itemId, itemKeyOf, itemName, newItemKey, scanLists, storedIndex, } from "./lists.js";
import { attachStack, stackId } from "./list-stack.js";
import { initialStack, stackStep } from "./list-stack-core.js";
import { initialRow, onScreen, rowStep } from "./list-stack-row-core.js";
import { createStackRow, rowHasButton } from "./list-stack-row.js";
import { createItemTools } from "./item-tools.js";
import { attachGroup, createOutlineWatch, createWarnings, scanGroups } from "./groups.js";
import { addressExists, isDefaultMediaWidget, MediaRenders, positionalLists, provideDiscardBackground, provideMediaOptions, readMediaOptions, shownFieldState, TaskRegistry, } from "./media-lifecycle.js";
import { finishView } from "./media-core.js";
import { checkMediaField, createMediaRenderer, createMediaWarnings, emptyKind, findTarget, markEmpty, mediaElement, seenBox, } from "./media-render.js";
import { DropGuard, Veils } from "./media-drop.js";
import { backgroundUploadStatus, provideDroppedFile, provideMediaServices } from "./media-widget.js";
import { describeMediaChange, foldMediaDiff, isAltMissing, isVideoField, mediaDiffIds, readMediaValue, sameMediaValue, } from "./media-value.js";
import { createPanelWrites } from "./panel-write.js";
import { itemPathIn, overlaps, replaces } from "./panel-write-core.js";
import { confirmPlan, rowView } from "./readiness-core.js";
import { createReadiness, focusTarget, messagesOf, writtenPaths } from "./readiness.js";
import { Signs, wearsSign } from "./signs.js";
import { ChangesUnavailableError, Session } from "./session.js";
import { format, mergeStrings, shortcutFor } from "./strings.js";
import { Sheet, Toast } from "./ui.js";
import { allows } from "./list-landing.js";
import { resolveValueMove } from "./value-move.js";
import { createDefaultWidgets, missingWidget, provideStatus, provideStrings } from "./widgets.js";
const TEXT_TYPES = new Set(["text", "richtext"]);
function sameValue(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}
function isConflict(error) {
    return error instanceof ContentRequestError && error.code === "conflict";
}
function errorMessage(error, strings) {
    if (error instanceof ContentRequestError)
        return error.message;
    if (error instanceof ChangesUnavailableError) {
        return error.reason === "moving" ? strings.changesKeptMoving : strings.changesUnreadable;
    }
    // Anything else came from fetch itself: the server could not be reached.
    return strings.networkError;
}
/** A field's `data-edit-value`: parsed as JSON, or the attribute as written when it is not JSON. */
function editValueAttribute(record) {
    const attribute = record.element.dataset.editValue;
    if (attribute === undefined || (record.cleared && attribute === record.cleared.editValue))
        return undefined;
    try {
        return JSON.parse(attribute);
    }
    catch {
        return attribute;
    }
}
/**
 * The starting value of an in-place text edit: the payload's when we have it, else `data-edit-value`, else the text
 * being edited (the element is the editor, so its text is what the editor starts from). Every other type reads the
 * fetched payload.
 */
function textValue(record, payload) {
    const fromPayload = payload === undefined ? undefined : valueAtPath(payload, record.info.path);
    if (fromPayload !== undefined)
        return fromPayload;
    const fromAttribute = editValueAttribute(record);
    return fromAttribute !== undefined ? fromAttribute : (record.element.textContent ?? "").trim();
}
/** The equality for a field's values: a media field's go through `sameMediaValue` (rule 9), the rest are compared as JSON. */
function sameFieldValue(type, left, right) {
    return type === "media" ? sameMediaValue(left, right) : sameValue(left, right);
}
const SHORT_LIMIT = 48;
function short(value) {
    const text = typeof value === "string" ? JSON.stringify(value) : (JSON.stringify(value) ?? String(value));
    return text.length > SHORT_LIMIT ? `${text.slice(0, SHORT_LIMIT - 1)}…` : text;
}
function formatTime(iso) {
    const when = new Date(iso);
    return Number.isNaN(when.getTime()) ? iso : when.toLocaleString();
}
function pad(value) {
    return String(value).padStart(2, "0");
}
/** A `Date` as a `datetime-local` value, to the minute. */
function localInputValue(when) {
    return (`${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}` +
        `T${pad(when.getHours())}:${pad(when.getMinutes())}`);
}
/** A `datetime-local` value (wall-clock time, no zone) as an ISO string with the browser's offset. */
function localToIso(value) {
    const when = new Date(value);
    if (value === "" || Number.isNaN(when.getTime()))
        return undefined;
    const offset = -when.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
    return `${localInputValue(when)}:${pad(when.getSeconds())}${zone}`;
}
/** A document's share of the change count. An unpublish changes a document without changing a field; it still counts. */
function changeCount(state) {
    return state.touched ? Math.max(state.touchedPaths.size, 1) : 0;
}
/**
 * Starts the editor on the page. It scans `root` for `[data-edit-field]`, loads those documents (100 keys per request),
 * and adds the outlines and the bar. You need to call it only for a signed-in editor, with `chrome.css` loaded, on a
 * page rendered with `editable()` attributes. `destroy()` gives your markup back as it found it.
 *
 * @example
 * ```ts
 * import "@yl/editor/chrome/chrome.css";
 * import { mountEditor } from "@yl/editor/chrome";
 *
 * const editor = mountEditor({ actorLabel: "Editing as Maya (Editor)" });
 * await editor.ready; // the first load has finished
 * ```
 * @see docs/chrome.md → Mounting it
 */
export function mountEditor(options = {}) {
    const strings = mergeStrings(options.strings);
    const base = options.base ?? "/api/content";
    const scanRoot = options.root ?? document.body;
    // Right-to-left is a documented limit (docs/chrome.md → Right-to-left pages): one warning per mount.
    const isRtl = (node) => node.getAttribute("dir") === "rtl" || getComputedStyle(node).direction === "rtl";
    if (isRtl(document.documentElement) || isRtl(scanRoot))
        console.warn("[yl-editor] This page is right-to-left, which the editor chrome doesn't support yet: its toolbars, bands and drag directions assume left-to-right and may be misplaced. See docs/chrome.md → Right-to-left pages.");
    const widgets = { ...createDefaultWidgets(strings), ...options.widgets };
    const client = createContentClient({ base });
    const disposer = new Disposer();
    // Media (ruling 5): the package's content render and `GET media` run only for the default media widget. The
    // lifecycle's policy (option B: a background upload waits for the editor's word, rules 1-9), its table and its
    // invariants are at the top of media-core.ts, the pure core. The mount is its shell:
    // - every lifecycle decision is a core event (`lifecycleStep`), with the facts the core can't know (`lifecycleWorld`:
    //   popovers, sheets, error toasts, list writes on their way, addresses gone); the mount only carries out effects
    //   (`carryOutLifecycle`), and a ready value is written only by a `commit` effect, through `settleValue`;
    // - every write of a field's state goes through `showField`, which derives it from the slot and the task;
    // - every repaint of a media field goes through `renders.show` (the renderer, its tickets, restore), and a media
    //   field never takes the text write, whichever widget is registered.
    // Shell state: `readyToastToken` (the one ready toast's token, cleared by the core's `hideReady`), `failureToasts`
    // (one token per entry id at most, deleted by `hideFailure`). Effects are carried out from what they carry, never by
    // looking their entry up in the registry: the same step may have released it. A step's commits come back from the
    // registry with it (`lifecycleStep`), so the mount keeps none.
    const mediaOptions = readMediaOptions(options.media);
    const mediaWarnings = createMediaWarnings();
    const renderer = isDefaultMediaWidget(widgets.media)
        ? createMediaRenderer({ client, warn: mediaWarnings })
        : undefined;
    const renders = renderer ? new MediaRenders(renderer) : undefined;
    const isMedia = (record) => renderer !== undefined && record.info.type === "media";
    /** Bumped by every Done: a continuation that started while editing does nothing after it. */
    let editEpoch = 0;
    /** The open Finish editing sheet's re-draw, run on every task change while it is open (rule 5). */
    let finishSync;
    /** The open Publish or Discard sheet's re-draw of its upload lines, run on every task change (rules 4 and 6). */
    let uploadNotes;
    /**
     * The field the floating badge is on now and what it says there; undefined while it is hidden. `syncBadge` writes it,
     * through `putBadgeOn`.
     */
    let badgeOn;
    /**
     * What the badge follows, told by the listeners at the end of this function: the field elements under the pointer and
     * holding focus, whether an unmarked one still shows its label (it goes on a scroll and when the pointer or focus
     * leaves), and where the pointer is. `hoverHeld`: since Go to field the pointer hasn't moved, so a field the scroll
     * brought under it doesn't count as hovered (M2).
     */
    const follow = {
        hovered: undefined,
        hoverLabel: false,
        focused: undefined,
        focusLabel: false,
        pointer: undefined,
        hoverHeld: false,
    };
    /** The one ready toast's token (rule 2), while it may be showing: the core decides which entry it names. */
    let readyToastToken;
    /** The toast after a run that held documents back (Show what's missing): hidden on Done. */
    let heldToastToken;
    /** Per entry id, the failure toast shown for it, while it may be showing. */
    const failureToasts = new Map();
    /**
     * Per `key:path`, the list writes (`listWrite`) queued and not yet settled: a positional ready value doesn't save
     * over one (rule 4). Incremented when a list write is queued, decremented in its `finally`; deleted at 0.
     */
    const listWritesOnWay = new Map();
    const live = element("div", { class: "cms-live", role: "status", "aria-live": "polite" });
    const descriptions = element("div", { class: "cms-visually-hidden" });
    const toast = new Toast(live, strings);
    const sheet = new Sheet(strings);
    const badge = new Badge();
    /** "No alt text": a second chip after the badge, for a media value this session loaded (§2.1, §8.2 ruling 6). */
    // Not a `.cms-badge`: the field's badge stays the one element of that class, for hosts and specs that look it up.
    const altChip = element("div", { class: "cms-badge--warning", "aria-hidden": "true", hidden: true }, [
        strings.mediaAltMissing,
    ]);
    const stateLine = element("b", { class: "cms-bar__actor" }, [
        [options.actorLabel, strings.draftsSaveAsYouGo].filter(Boolean).join(" · "),
    ]);
    const changesLine = element("small", { class: "cms-bar__changes" });
    const scheduleLine = element("div", { class: "cms-bar__schedule", hidden: true });
    const actions = element("div", { class: "cms-bar__actions" });
    // The slide index of the stacked list the editor is on (#83, D7): built once, first in the bar, hidden until a
    // stacked list shows. Its host is wired below, with the stacked lists (`rowHost`), which it calls only on a press.
    const stackRow = createStackRow(strings, {
        switchTo: (id, item) => rowHost.switchTo(id, item),
        openTools: (id) => rowHost.openTools(id),
        closeTools: (id) => rowHost.closeTools(id),
        add: (id) => rowHost.add(id),
        act: (id, item, action, pressed) => rowHost.act(id, item, action, pressed),
        dragStart: (id) => rowHost.dragStart(id),
        drop: (id, item, place) => rowHost.drop(id, item, place),
        focusFirstField: (id, item) => rowHost.focusFirstField(id, item),
        back: (id) => rowHost.back(id),
        announce: (message) => toast.announce(message),
        fallback: () => [...actions.querySelectorAll("button")].find((node) => !node.hidden),
    });
    const bar = element("div", { class: "cms-bar", role: "region", "aria-label": strings.editingRegion }, [
        stackRow.node,
        element("div", { class: "cms-bar__state" }, [stateLine, changesLine, scheduleLine]),
        actions,
    ]);
    const enterButton = button(strings.editThisPage, () => setEditing(true), "primary", {
        class: "cms-btn cms-btn--primary cms-enter",
        hidden: true,
    });
    const chrome = element("div", { class: "cms-root" }, [
        bar,
        sheet.node,
        toast.node,
        badge.node,
        altChip,
        enterButton,
        live,
        descriptions,
    ]);
    // B18: the bar's height, px, as `--cms-bar-h` on the chrome root, so a surface above the bar (the sheet) clears it
    // when the row or the schedule line makes it taller. One ResizeObserver on the bar, watching it while editing (the
    // mount and Edit observe, Done lets go: not editing, the bar is hidden and nothing reads it); the disposer
    // disconnects it.
    const barObserver = typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            // Not editing nothing reads it (review round 10 finding 2): Done removed it, and Edit's first callback writes it.
            if (!editing)
                return;
            const height = Math.round(bar.getBoundingClientRect().height * 100) / 100;
            chrome.style.setProperty("--cms-bar-h", `${height}px`);
        });
    // The mount starts editing (`editing` is true until Done), so the bar is watched from here.
    barObserver?.observe(bar);
    disposer.add(() => barObserver?.disconnect());
    let fields = [];
    let byElement = new Map();
    let lists = [];
    let groups = [];
    /** The groups' console warnings, once per element per mount. */
    const groupWarnings = createWarnings();
    /**
     * Fields whose document the editor doesn't have (the server doesn't know it, or Discard deleted it): never a group's
     * members. Set with their reason, by `dressRecord` and Discard; weak, so a record a rescan dropped isn't held.
     */
    const withoutDocument = new WeakSet();
    /** A field's emptied state, kept for an element that left the page, in case Undo puts it back. */
    const clearedOf = new WeakMap();
    /** The reason fields are locked after the last load failed, until one succeeds. */
    let loadError;
    /**
     * Documents whose lists' markup is about to change: a list write on its way, or a swap queued or running (one after
     * Discard, Restore or a conflict too). A swap replaces a document's outermost lists, so the lock is the document,
     * counted per holder: nothing inside any of its lists (a nested list, another document's list nested in one) acts or
     * opens until every holder is done.
     */
    const locks = new Map();
    const lock = (key) => locks.set(key, (locks.get(key) ?? 0) + 1);
    const unlock = (key) => {
        const left = (locks.get(key) ?? 1) - 1;
        if (left <= 0) {
            locks.delete(key);
            queueRecheck();
        }
        else
            locks.set(key, left);
    };
    /** Removals that Undo puts back, newest last. */
    const removals = [];
    let active = null;
    /**
     * Per slot, the element whose widget last opened on it: the copy of a field shown more than once that was edited. One
     * entry per slot (the session keeps its slots), replaced by each open, never read after the slot is gone.
     */
    const editedIn = new WeakMap();
    /**
     * A popover field between its click and `active`: it waits for its stored value. Set before that read, cleared as it
     * settles (whatever the open then does), and counted as open only while its ticket is the newest: an open that has
     * been superseded gives up on its own.
     */
    let opening;
    let editing = true;
    /**
     * A refresh has taken the page's fields afresh (`scan`) and not yet dressed them (`dress`). No field can take Go to
     * field's focus meanwhile, so an open Publish sheet keeps its rows as drawn until `dress()`, whose `sync()` redraws
     * them (review round 7). Bound: set only by a refresh's `scan()`, cleared by its `dress()`, which runs on success and
     * failure alike; only `destroy()` (which tears the sheet down) skips it.
     */
    let undressed = false;
    /** Warns when two dashed outlines cross; quiet while not editing. */
    const outlines = createOutlineWatch(scanRoot, () => editing);
    let destroyed = false;
    /**
     * Whether what a list write came to may still do `effect` (list-landing.ts): after `destroy()` only content is written
     * (an arrange, a drop's put-back, a catch-up's render). Every effect of a list write, or of a catch-up, asks here with
     * the landing it is in: what landed, never a neighbouring cell. A field save is no landing: it asks `destroyed`.
     */
    const may = (landing, effect) => allows(destroyed ? "destroyed" : "mounted", landing, effect);
    let openTicket = 0;
    /** The toast that reported the last failed load, hidden once a load succeeds. */
    let loadFailureToast;
    /** The last conflict toast raised per slot id, so resolving one hides only its own: one entry per field at most. */
    const conflictToasts = new Map();
    const session = new Session(client, {
        stateChanged(slot) {
            // A save that lands after destroy: the markup is the host's again.
            if (destroyed)
                return;
            for (const record of recordsFor(slot))
                showField(record, slot.state);
            if (slot.state === "saving")
                toast.show(strings.saving, "saving");
            updateBar();
            // A refresh waiting for the document's saves to settle.
            if (dataRefreshes.has(slot.key))
                queueRecheck();
        },
        saved(slot, value, document) {
            noteLanded(slot.key, [slot.path]);
            if (destroyed)
                return;
            readiness.dispatch({ type: "saved", key: slot.key, paths: writtenPaths(slot.path, document.payload) });
            for (const record of recordsFor(slot)) {
                record.cleared = undefined;
                if (!TEXT_TYPES.has(record.info.type))
                    render(record, value);
            }
            // A chip names its item from the label field: a saved text field of a stacked list renames it (F9).
            if (recordsFor(slot).some((record) => inStack(record.element)))
                syncRow();
            // The draft moved: an open Publish sheet asks again about this document.
            readiness.dispatch({ type: "save", key: slot.key });
            if (slot.state === "saved") {
                toast.show(strings.saved, "saved");
                settleDataOrder(slot);
            }
            // After the Saved toast, so the note is the one that shows.
            listLanded(slot.key, slot.path);
            // A ready value its list write kept back is offered once that write settles (finding 2).
            queueMicrotask(offerPending);
        },
        failed(slot, error) {
            if (destroyed)
                return;
            queueMicrotask(offerPending);
            const label = mediaLabel(slot);
            if (label !== undefined && error instanceof ContentRequestError && error.code === "path") {
                // The item the media was for has gone: a Retry could never succeed.
                session.dropSaves(slot.key, (path) => path === slot.path);
                backgroundError(format(strings.mediaItemGone, { label }));
                return;
            }
            toast.show(format(strings.saveFailed, { message: errorMessage(error, strings) }), "error", [
                { label: strings.retry, onClick: () => void session.retry(slot), variant: "primary" },
            ]);
        },
        conflicted(slot) {
            if (destroyed)
                return;
            queueMicrotask(offerPending);
            const shown = toast.show(strings.conflict, "error", [
                { label: strings.keepMine, onClick: () => void session.keepMine(slot), variant: "danger" },
                { label: strings.takeTheirs, onClick: () => takeTheirs(slot), variant: "primary" },
            ]);
            conflictToasts.set(slot.id, shown);
        },
        took(document) {
            noteLanded(document.key);
            readiness.dispatch({ type: "took", key: document.key });
            readiness.dispatch({ type: "catchUp", key: document.key });
            // That slot's save goes out after the take whatever the widget does, and the widget started from it.
            const open = active;
            if (open?.record.info.key === document.key && !open.slot.pending && !open.slot.sending)
                open.theirs = document;
            // A background task is marked the same way, running or ready, unless a save of its slot is on its way.
            // The key first: another document's entries are not this catch-up's, and their slots aren't read.
            const skip = tasks.all().filter((entry) => {
                if (entry.key !== document.key)
                    return false;
                const slot = session.slot(entry.key, entry.path);
                return slot.pending !== undefined || slot.sending !== undefined;
            });
            lifecycleStep({
                type: "catchUp",
                key: document.key,
                theirs: document,
                skip: skip.map((entry) => entry.slotId),
            });
        },
    }, base, (key) => panelWrites.holds(key));
    const readiness = createReadiness({
        client,
        strings,
        fields: () => fields,
        payload: (key) => session.documents.get(key)?.payload,
        canEdit: (key) => session.documents.get(key)?.access.edit === true,
        settled: async (key) => {
            do {
                await session.pending(key);
            } while (session.isSaving(key));
        },
        announce: (text) => toast.announce(text),
        redraw: redrawMarks,
        // `publish-check` allows canEdit OR canPublish: its 403 means both are gone, Go to field with them.
        forbidden: (key) => {
            const state = session.documents.get(key);
            if (state)
                state.access = { ...state.access, edit: false, publish: false };
            readiness.dispatch({ type: "editLost", key });
            readiness.dispatch({ type: "accessLost", key });
        },
    });
    const tasks = new TaskRegistry({ world: lifecycleWorld, effect: carryOutLifecycle, report: reportHostTaskError }, (entry) => ({
        phase: "failed",
        message: strings.mediaServerError,
        // A broken task has nothing left to retry: Open reopens the field, which starts afresh (finding 6).
        action: { label: strings.mediaOpen, run: () => lifecycleStep({ type: "toastOpen", id: entry.id }) },
    }));
    /**
     * One lifecycle event: the core decides, the registry and `carryOutLifecycle` carry out. `commits` are the settling
     * of this step's own commits, never those of a step one of its effects started.
     */
    function lifecycleStep(input) {
        // A host task whose `abort()` (or `subscribe`, or its unsubscribe) throws never breaks the mount's own flow: Stop
        // and finish still finishes, destroy() still tears down, a refresh isn't a failed load. Reported once per throw.
        return tasks.dispatch(input, undefined, reportHostTaskError);
    }
    function reportHostTaskError(error, source = "task") {
        console.error(source === "mount"
            ? "[yl-editor] The editor threw while it carried out a background task's update. The editor carried on."
            : "[yl-editor] A background task threw while the editor followed, stopped or let go of it (its done, state, abort(), subscribe or unsubscribe). The editor carried on. See docs/chrome.md → Media fields.", error);
    }
    /** What the step said comes next (the Finish sheet, Done). */
    function nextOf(effects) {
        const found = effects.find((effect) => effect.kind === "next");
        return found?.kind === "next" ? found.next : undefined;
    }
    /** The entries a page event's drop named. */
    function namedBy(effects) {
        const found = effects.find((effect) => effect.kind === "note");
        return found?.kind === "note" ? found.entries : [];
    }
    /** The facts the core can't know, read fresh at each event (the registry adds what each task's state says). */
    function lifecycleWorld(entries, claiming, addresses) {
        // Addresses are read only for an event that reads them (`readsAddresses`): a task's progress reads no save slot.
        const slots = addresses
            ? [...entries, ...(claiming ? [claiming] : [])]
            : [];
        const popovers = [];
        if (active && !active.closed)
            popovers.push(active.slot.id);
        if (opening !== undefined && opening.ticket === openTicket)
            popovers.push(opening.record.id);
        // A panel write on its way keeps an overlapping task's outcome untold, as a popover on its field does: it is told
        // once the write settles (`offerPending`). And its ready value isn't saved over that write (`busy`).
        const heldByPanel = (entry) => panelWrites.holds(entry.key, entry.path);
        popovers.push(...entries.filter(heldByPanel).map((entry) => entry.slotId));
        return {
            destroyed,
            editing,
            popovers,
            sheetOpen: sheet.isOpen,
            errorShowing: toast.showingError,
            busy: slots.filter((entry) => listWriteOnWay(entry) || heldByPanel(entry)).map((entry) => entry.slotId),
            gone: slots.filter(addressGone).map((entry) => entry.slotId),
        };
    }
    /** Whether the item a slot's address sits in has gone from its document, or the document has. */
    function addressGone(entry) {
        const state = session.documents.get(entry.key);
        return !state || (state.payload !== undefined && !addressExists(state.payload, entry.path, valueAtPath));
    }
    /** Carries out what the core decided, in order (rules 1-8), from what each effect carries. A commit returns its settling. */
    function carryOutLifecycle(effect) {
        switch (effect.kind) {
            case "changed":
                onTaskChanged(effect.slotId);
                return;
            case "hideFailure": {
                const token = failureToasts.get(effect.id);
                if (token !== undefined)
                    toast.hideIf(token);
                failureToasts.delete(effect.id);
                return;
            }
            case "hideReady":
                if (readyToastToken !== undefined)
                    toast.hideIf(readyToastToken);
                if (effect.clear)
                    readyToastToken = undefined;
                return;
            case "tellFailed": {
                const { state } = effect;
                const token = backgroundError(state.message, state.action ? [state.action] : []);
                if (token === undefined)
                    failureToasts.delete(effect.id);
                else
                    failureToasts.set(effect.id, token);
                return;
            }
            case "tellReady": {
                const message = format(strings.mediaReadyToast, { label: effect.label });
                if (!effect.show) {
                    toast.announce(message);
                    return;
                }
                const { id } = effect;
                readyToastToken = toast.show(message, "info", [
                    { label: strings.mediaSave, onClick: () => lifecycleStep({ type: "toastSave", id }), variant: "primary" },
                    { label: strings.mediaOpen, onClick: () => lifecycleStep({ type: "toastOpen", id }), variant: "ghost" },
                ]);
                return;
            }
            case "remember":
                renderer?.remember(effect.key, effect.media);
                return;
            case "commit": {
                const slot = session.slot(effect.key, effect.path);
                const settled = settleValue(slot, effect.fieldType, effect.initial, effect.theirs, effect.value, (theirs) => showTheirsAll(slot, theirs));
                return settled ?? Promise.resolve();
            }
            case "closePopover":
                // A popover on the slot would put its own value back when it closes: it goes first, settling nothing, while
                // its entry is still registered (its widget may read `ctx.background` or hand the task back). The registry
                // then steps `saveAfterClose`, which saves from the facts after the close.
                openTicket += 1;
                closeActive(false);
                return;
            case "itemGone":
                backgroundError(format(strings.mediaItemGone, { label: effect.label }));
                return;
            case "open": {
                const record = fields.find((candidate) => candidate.id === effect.slotId && candidate.element.isConnected);
                if (record)
                    void openField(record);
                return;
            }
            case "note":
                if (effect.reason === "list") {
                    backgroundError(format(strings.mediaListChanged, { label: labelsOf(effect.entries) }));
                }
                else if (effect.reason === "refresh") {
                    backgroundError(format(strings.mediaCantSave, { label: labelsOf(effect.entries) }));
                }
                return;
            case "announce":
                // The core says a ready value waits for a write on its way: a list's, or else a panel's.
                toast.announce(tasks.holding().some(listWriteOnWay) ? strings.listBusy : strings.saving);
                return;
            case "expireLeaving": {
                const { id } = effect;
                queueMicrotask(() => lifecycleStep({ type: "leavingExpired", id }));
                return;
            }
            case "next":
                return;
        }
    }
    /** The label of a media field shown for `slot`, if one is (only with the default media widget). */
    function mediaLabel(slot) {
        const record = recordsFor(slot).find(isMedia);
        return record ? (record.info.label ?? record.info.path) : undefined;
    }
    /** A background error never replaces an error toast: the outline and the popover keep it recoverable. */
    function backgroundError(message, actions = []) {
        if (toast.showingError) {
            toast.announce(message);
            return undefined;
        }
        return toast.show(message, "error", actions.map((action) => ({ label: action.label, onClick: () => action.run(), variant: "primary" })));
    }
    /**
     * The one writer of a field's state: `base` is what its save slot would show; the slot's task may say more, and a
     * marked field with nothing more pressing to say is `unready` (#102, rule 3). Its description follows. After
     * `destroy()` the markup is the host's: no state is written, whatever path asks (#68, review round 2). Most callers
     * (a save, a task, a dressing) are no list landing; a catch-up asks its own cell before it calls this (`repaint`).
     */
    function showField(record, base) {
        if (destroyed)
            return;
        const entry = tasks.get(record.id);
        const state = shownFieldState(base, entry ? tasks.phase(entry) : undefined);
        const atRest = state === "idle" || state === "saved";
        showState(record, atRest && marksOn(record).length > 0 ? "unready" : state);
        describe(record);
        if (isMedia(record))
            queueVeils();
        queueSigns();
    }
    /** The marks drawn on a field: a dressed, editable one's only (#102). */
    function marksOn(record) {
        if (record.detach === undefined || !record.editable)
            return [];
        return (readiness.state().marks[record.info.key] ?? []).filter((mark) => mark.path === record.info.path);
    }
    /** The document's marks changed: its dressed fields show their state again, then the badge (#102, rule 4). */
    function redrawMarks(key) {
        for (const record of fields) {
            if (record.info.key === key && record.detach !== undefined)
                showField(record, session.slot(key, record.info.path).state);
        }
        syncBadge();
        queueSigns();
    }
    /**
     * A dressed, editable media field's state in words (§8.7), and whether its value, loaded this session, has no alt
     * text and isn't decorative (ruling 6: a value never loaded claims nothing).
     */
    function mediaNote(record) {
        if (!isMedia(record) || !record.editable || record.detach === undefined)
            return { altMissing: false };
        const label = record.info.label ?? record.info.path;
        const entry = tasks.get(record.id);
        const phase = entry ? tasks.phase(entry) : undefined;
        if (phase === "running")
            return { said: format(strings.mediaBadgeUploading, { label }), altMissing: false };
        if (phase === "failed")
            return { said: format(strings.mediaBadgeFailed, { label }), altMissing: false };
        const empty = emptyKind(record.element);
        if (empty)
            return { said: empty === "video" ? strings.mediaEmptyVideo : strings.mediaEmpty, altMissing: false };
        const payload = session.documents.get(record.info.key)?.payload;
        if (payload === undefined)
            return { altMissing: false };
        const committed = session.committedValue(record.info.key, record.info.path);
        const read = readMediaValue(committed ? committed.value : valueAtPath(payload, record.info.path));
        // R4, M28: a video field has no alt text to miss, legacy `{ id }` values included.
        return { altMissing: read.status === "media" && !isVideoField(record.element) && isAltMissing(read.media) };
    }
    /**
     * The one writer of a dressed field's description: the messages of its marks first (#102, rule 6), then its name, with
     * a media field's own state (empty, uploading, failed or missing alt, §8.7).
     */
    function describe(record) {
        if (record.detach === undefined)
            return;
        const said = [messagesOf(marksOn(record)), restingDescription(record)].filter(Boolean).join(" · ");
        if (record.description.textContent !== said)
            record.description.textContent = said;
    }
    /** A field's description with no mark on it. */
    function restingDescription(record) {
        if (!isMedia(record) || !record.editable)
            return describeField(record, strings.pressEnterToEdit);
        const note = mediaNote(record);
        const base = badgeText(record);
        return note.said === strings.mediaEmpty || note.said === strings.mediaEmptyVideo
            ? `${base} · ${note.said}`
            : note.said !== undefined
                ? `${note.said} · ${strings.pressEnterToEdit}`
                : note.altMissing
                    ? `${base} · ${strings.mediaAltMissing} · ${strings.pressEnterToEdit}`
                    : `${base} · ${strings.pressEnterToEdit}`;
    }
    /**
     * The badge's field now (#102, rule 5): the one a file is dragged over, else the hovered one, else the focused one. A
     * marked field counts while its box is in view, an unmarked one while its label is still due. One off the page never
     * does, nor one in a slide a switch hid (`stackDispatch` forgets it).
     */
    function badgeField() {
        if (dragOver?.element.isConnected && dragOver.detach !== undefined)
            return dragOver;
        const at = (node, label) => {
            const record = node?.isConnected ? byElement.get(node) : undefined;
            if (!record)
                return undefined;
            return (marksOn(record).length > 0 ? inView(seenBox(record.element)) : label) ? record : undefined;
        };
        return ((follow.hoverHeld ? undefined : at(follow.hovered, follow.hoverLabel)) ?? at(follow.focused, follow.focusLabel));
    }
    /** Whether any of the element's box is inside the window: read from the rendered box. */
    function inView(node) {
        if (node.getClientRects().length === 0)
            return false;
        const box = node.getBoundingClientRect();
        const width = document.documentElement.clientWidth || window.innerWidth;
        return box.bottom >= 0 && box.right >= 0 && box.top <= window.innerHeight && box.left <= width;
    }
    /** What the badge says on `record`: drop here (§2.1), ready to save (rule 2), its marks' messages, else its label. */
    function badgeWords(record) {
        const label = record.info.label ?? record.info.path;
        if (dragOver === record && takesDrop(record))
            return { text: format(strings.mediaDropHere, { label }), unready: false };
        const entry = tasks.get(record.id);
        if (entry?.ready)
            return { text: format(strings.mediaReadyBadge, { label: entry.label }), unready: false };
        const messages = messagesOf(marksOn(record));
        return messages === "" ? { text: badgeText(record), unready: false } : { text: messages, unready: true };
    }
    /**
     * The floating badge and its chip, drawn from what is true now: the one function that shows, moves or hides them. Every
     * listener, and whatever changes the marks, the tasks or the fields on the page, calls it. In a refresh's gap no field
     * is dressed: the badge stays as drawn until `dress()` calls it again.
     */
    function syncBadge() {
        if (undressed && editing && !destroyed)
            return;
        const record = destroyed || !editing ? undefined : badgeField();
        if (!record) {
            putBadgeOn(undefined);
            badge.hide();
            altChip.hidden = true;
            return;
        }
        const words = badgeWords(record);
        putBadgeOn({ record, words });
        badge.show(record, words, seenBox(record.element));
        const entry = tasks.get(record.id);
        badge.node.classList.toggle("cms-badge--ready", entry?.ready !== undefined);
        describe(record);
        const missing = !entry && mediaNote(record).altMissing;
        altChip.hidden = !missing;
        if (missing)
            placeAltChip(badge.node.getBoundingClientRect());
    }
    /** The field whose messages the badge shows. */
    const messageOn = () => (badgeOn?.words.unready ? badgeOn.record : undefined);
    /**
     * The one writer of `badgeOn`. The signs are asked for only when the message changes field: the signs' own frame
     * calls `syncBadge`, so asking every time would never end.
     */
    function putBadgeOn(next) {
        const before = messageOn();
        badgeOn = next;
        if (messageOn() !== before)
            queueSigns();
    }
    // ---------- The signs on marked fields (#102, rule 13) ----------
    const signs = new Signs(chrome, scanRoot, syncBadge);
    let signsQueued = false;
    /** One sign sync per microtask, so before the next paint, however many fields changed in it. */
    function queueSigns() {
        if (signsQueued)
            return;
        signsQueued = true;
        queueMicrotask(() => {
            signsQueued = false;
            syncSigns();
        });
    }
    /** The one caller of `signs.sync`: the exact set, worked out from what is true now. */
    function syncSigns() {
        const marked = destroyed || !editing ? [] : fields.filter((record) => record.element.isConnected && marksOn(record).length > 0);
        const message = messageOn();
        const signed = marked.filter((record) => wearsSign({ shown: record.shown, message: record === message, offSlide: hiddenInStack(record.element) }));
        signs.sync(signed.map((record) => record.element), marked.map((record) => record.element));
    }
    /** Where the pointer is now. It moved since Go to field: what it is over counts as hovered again. */
    function notePointer(event) {
        const { clientX: x, clientY: y } = event;
        const moved = follow.pointer !== undefined && (follow.pointer.x !== x || follow.pointer.y !== y);
        follow.pointer = { x, y };
        if (!follow.hoverHeld || !moved)
            return;
        follow.hoverHeld = false;
        syncBadge();
    }
    /** An unmarked field's label goes: the page scrolled, or the pointer or focus left. A message stays (#102). */
    function dropLabels() {
        follow.hoverLabel = false;
        follow.focusLabel = false;
    }
    /**
     * The chip beside the badge's rendered box, never over it: after it on its line, else before it, else on the next
     * line under it. Its gap is its physical `margin-left` (the same in RTL), read from its computed style; its width
     * from its own rendered box. Custom properties set the left edge before that margin.
     */
    function placeAltChip(box) {
        const gap = computedPixels(getComputedStyle(altChip), "margin-left", 4);
        const viewport = document.documentElement.clientWidth || window.innerWidth;
        const put = (left, top) => {
            altChip.style.setProperty("--cms-badge-left", `${left - gap}px`);
            altChip.style.setProperty("--cms-badge-top", `${top}px`);
        };
        put(box.right + gap, box.top);
        const width = altChip.getBoundingClientRect().width;
        if (box.right + gap + width <= viewport)
            return;
        if (box.left - gap - width >= 0)
            return put(box.left - gap - width, box.top);
        put(Math.max(0, Math.min(box.left, viewport - width)), box.bottom + gap);
    }
    // ---------- Drop, paste and the veil (§8.7): the default media widget's only (ruling 5) ----------
    /** The media field a file drag is over now, as the drop guard last said: the badge follows it. */
    let dragOver;
    /** A file dropped on `record` would upload now: editable, no list or panel's write in the way. */
    const takesDrop = (record) => record.editable && !isBusy(record.element) && !panelWrites.holds(record.info.key, record.info.path);
    const dropGuard = renderer
        ? new DropGuard({
            fieldAt(node) {
                if (!editing || destroyed || node.closest(".cms-root"))
                    return undefined;
                const target = node.closest("[data-edit-field]");
                const record = target ? byElement.get(target) : undefined;
                return record && isMedia(record) && record.detach !== undefined ? record : undefined;
            },
            takes: takesDrop,
            over(record) {
                dragOver = record;
                if (!record)
                    dropLabels();
                syncBadge();
            },
            // A locked field says why and a busy list says listBusy, as a click does; a running task is replaced.
            open: (record, dropped) => void openField(record, dropped),
            urlDrop: () => toast.show(strings.mediaUrlDrop, "info"),
        })
        : undefined;
    const veils = renderer ? new Veils(chrome) : undefined;
    let veilsQueued = false;
    /** The guard is on only while editing with a dressed media field; the veils follow the tasks. */
    function syncMediaChrome() {
        dropGuard?.set(editing && !destroyed && fields.some((record) => isMedia(record) && record.detach !== undefined));
        queueVeils();
    }
    /** One veil sync per microtask, however many fields and tasks changed in it. */
    function queueVeils() {
        if (!veils || veilsQueued)
            return;
        veilsQueued = true;
        queueMicrotask(() => {
            veilsQueued = false;
            syncVeils();
        });
    }
    /**
     * A veil over every connected copy of a media field whose slot's task runs with its popover closed (option B: a
     * ready entry shows its badge and outline, a failed one its outline). Worked out from the slot and the markup now.
     */
    function syncVeils() {
        if (!veils)
            return;
        if (destroyed || !editing)
            return veils.sync([]);
        const specs = [];
        for (const record of fields) {
            if (!isMedia(record) || record.detach === undefined || !record.element.isConnected)
                continue;
            // A field in a slide the stack hides gets no veil over the slide shown in its place (review round 8 finding 3).
            if (hiddenInStack(record.element))
                continue;
            const entry = tasks.get(record.id);
            const task = entry ? tasks.task(entry) : undefined;
            if (!entry || !task || tasks.phase(entry) !== "running" || popoverOn(record.id))
                continue;
            const said = backgroundUploadStatus(task, strings);
            const state = tasks.stateOf(entry);
            const box = mediaElement(findTarget(record.element)) ?? record.element;
            specs.push({
                element: record.element,
                box,
                text: said?.text ?? format(strings.mediaBadgeUploading, { label: entry.label }),
                percent: said ? said.percent : state.phase === "running" ? state.percent : null,
            });
        }
        veils.sync(specs);
    }
    /** Whether a popover is open, or opening, on the slot: a task ready then is the popover's (rule 1). */
    function popoverOn(slotId) {
        if (active && !active.closed && active.slot.id === slotId)
            return true;
        return opening !== undefined && opening.ticket === openTicket && opening.record.id === slotId;
    }
    /** A task changed, or was claimed or released: its fields, the badge and the open sheets say so now. */
    function onTaskChanged(slotId) {
        for (const record of fields) {
            if (record.id === slotId)
                showField(record, session.slot(record.info.key, record.info.path).state);
        }
        // A badge showing on the field says what its task says now (finding 5); one whose field left the page goes.
        if (badgeOn?.record.id === slotId)
            syncBadge();
        uploadNotes?.();
        finishSync?.();
    }
    /**
     * What a popover, an opening or a Publish sheet kept back, told once it has gone (rule 2, finding 5). Queued after
     * the close that called it has settled (a microtask), so an entry the close let go is not told.
     */
    function offerPending() {
        lifecycleStep({ type: "offer" });
    }
    /**
     * The commit rule for a value a widget or the editor's word on a ready task hands over: the changed check against
     * where it started, then a held conflict when it is marked theirs, else the save queue. `type` is the field's: it
     * picks the equality.
     */
    function settleValue(slot, type, initial, theirs, next, show) {
        const changed = !sameFieldValue(type, next, initial) || slot.state === "failed";
        if (theirs) {
            // Sent now, it would go out on their version and overwrite what the editor hasn't seen.
            if (destroyed)
                return undefined;
            // A value equal to theirs is nothing to decide about, and settles a conflict already held as Take theirs does.
            if (sameFieldValue(type, next, valueAtPath(theirs.payload, slot.path))) {
                if (slot.conflict)
                    takeTheirs(slot);
                else {
                    // The editor chose theirs over a value that failed to save: that value is no longer theirs to retry.
                    if (slot.state === "failed")
                        session.takeTheirs(slot);
                    show(theirs);
                }
            }
            else if (changed)
                session.holdConflict(slot.key, slot.path, next, theirs);
            else
                show(theirs);
            return undefined;
        }
        if (!changed)
            return undefined;
        return session.save(slot.key, slot.path, next);
    }
    /** `showTheirs` for every copy of a field: a task closed with nothing new to hold shows the adopted value. */
    function showTheirsAll(slot, theirs) {
        if (slot.conflict) {
            void session.save(slot.key, slot.path, slot.failedValue);
            return;
        }
        if (slot.state === "failed")
            return;
        for (const record of recordsFor(slot)) {
            render(record, valueAtPath(theirs.payload, slot.path), true);
            showField(record, "idle");
        }
    }
    /** The labels of `stopped` folded into a lifecycle toast: " Discard dropped the upload for Hero image." */
    function stoppedNote(action, stopped) {
        if (stopped.length === 0)
            return "";
        return ` ${format(strings.mediaStoppedBy, { action, label: labelsOf(stopped) })}`;
    }
    function labelsOf(entries) {
        return entries.map((entry) => entry.label).join(", ");
    }
    /**
     * A write to `path` of `key` has landed (rule 4, finding 1): a positional address that counts its index in `path`
     * may name another item now, so its entries, running or ready, are dropped, with a note. A write that is a no-op,
     * refused, failed or conflicted never gets here.
     */
    function listLanded(key, path) {
        lifecycleStep({ type: "listLanded", key, path });
    }
    /** Whether a write to one of the lists `entry`'s positional address counts its index in is queued or on the wire. */
    function listWriteOnWay(entry) {
        return positionalLists(entry.path).some((list) => {
            const slot = session.slot(entry.key, list);
            return slot.pending !== undefined || slot.sending !== undefined || listWritesOnWay.has(`${entry.key}:${list}`);
        });
    }
    function recordsFor(slot) {
        return fields.filter((record) => record.id === slot.id);
    }
    /**
     * Repaint a host element after a value changed underneath it, if it is plain text we can safely replace or rich text,
     * which is rendered from its sanitised HTML whatever the element held (a value that isn't a string empties it, as it
     * does plain text). A save never
     * passes `undefined`, but content replaced by Discard, Restore or a conflict can lack the path: `clearMissing` then
     * empties plain text, so the page stops showing a value that is gone, and sets aside the `data-edit-value` it had at
     * that moment. A field already emptied keeps the one set aside then: a later one is the host's. A field it can't
     * empty still shows its content, so its attribute stands. `cms:change` carries `undefined` either way.
     */
    function render(record, value, clearMissing = false) {
        // No text write for media (rule 8), whichever widget is registered: an empty wrapper or an <img> never gets
        // `textContent`. With the default widget it goes through the content render; a host widget gets cms:change only.
        if (record.info.type === "media") {
            const { key, path } = record.info;
            if (renders)
                renders.show({ field: record.element, key, path, value, clearMissing });
            else
                record.element.dispatchEvent(new CustomEvent("cms:change", { bubbles: true, detail: { key, path, value } }));
            return;
        }
        const target = record.element;
        const richText = record.info.type === "richtext";
        const plain = !richText && target.children.length === 0 && record.info.type !== "toggle";
        if (value !== undefined)
            record.cleared = undefined;
        if (richText && value === undefined && clearMissing) {
            record.cleared ??= { editValue: target.dataset.editValue };
            target.replaceChildren();
        }
        else if (richText && value !== undefined) {
            renderRichText(target, typeof value === "string" ? value : "");
        }
        else if (plain && value === undefined && clearMissing) {
            record.cleared ??= { editValue: target.dataset.editValue };
            target.textContent = "";
        }
        else if (plain && value !== undefined) {
            target.textContent = Array.isArray(value)
                ? value.join(", ")
                : value === null || typeof value === "object"
                    ? ""
                    : String(value);
        }
        // A chip names its item from the label field's text: read again when any field of the list renders (F9).
        if (inStack(target))
            syncRow();
        target.dispatchEvent(new CustomEvent("cms:change", { bubbles: true, detail: { key: record.info.key, path: record.info.path, value } }));
    }
    function takeTheirs(slot) {
        const payload = session.takeTheirs(slot);
        // No payload means no conflict was held, so nothing says the value is gone.
        const clearMissing = payload !== undefined;
        for (const record of recordsFor(slot)) {
            // A widget reopened on the field would put its own content back when it closes, over theirs.
            if (active?.record === record)
                closeActive(false);
            render(record, valueAtPath(payload, slot.path), clearMissing);
        }
        const shown = conflictToasts.get(slot.id);
        conflictToasts.delete(slot.id);
        if (shown !== undefined)
            toast.hideIf(shown);
    }
    function touchedDocuments() {
        return [...session.documents.values()].filter((state) => state.touched);
    }
    /** What Publish and Discard list: touched documents, plus any whose first save is still queued or on the wire. */
    function bulkDocuments() {
        return [...session.documents.values()].filter((state) => state.touched || session.isSaving(state.key));
    }
    function updateBar() {
        const touched = touchedDocuments();
        const fieldCount = touched.reduce((sum, state) => sum + changeCount(state), 0);
        changesLine.dataset.documents = String(touched.length);
        changesLine.dataset.fields = String(fieldCount);
        changesLine.textContent =
            fieldCount === 0
                ? strings.noChanges
                : touched.length > 1
                    ? format(strings.changesAcross, { fields: fieldCount, documents: touched.length })
                    : fieldCount === 1
                        ? strings.oneChange
                        : format(strings.changes, { fields: fieldCount });
        const scheduled = [...session.documents.values()].filter((state) => state.scheduledAt !== null);
        scheduleLine.hidden = scheduled.length === 0;
        scheduleLine.replaceChildren(...scheduled.map((state) => element("p", { class: "cms-bar__scheduled", "data-key": state.key }, [
            element("small", {}, [
                format(strings.scheduledFor, { key: state.key, time: formatTime(state.scheduledAt ?? "") }),
            ]),
            state.access.publish ? button(strings.publishNow, () => publishNow(state.key), "ghost") : null,
        ])));
    }
    function closeActive(returnFocus, commit = false) {
        const current = active;
        if (!current)
            return;
        if (commit && current.handle?.commit) {
            // The widget's commit closes it through the context (and skips the save when nothing changed).
            current.handle.commit();
            if (active !== current)
                return;
        }
        current.closed = true;
        active = null;
        current.handle?.destroy();
        current.record.element.classList.remove("cms-field--editing");
        if (returnFocus && !destroyed)
            current.record.element.focus();
        // A task the popover left running shows its veil now.
        queueVeils();
        queueRecheck();
        // What the popover kept back is told once its own settling (commit, cancel, hand-over) has run.
        queueMicrotask(offerPending);
    }
    /** Opens the field's widget. `dropped`: a file dropped or pasted on a media field, which its popover uploads. */
    async function openField(record, dropped) {
        // Its markup is about to be replaced by the page's.
        if (refuseBusy(record.element))
            return;
        if (!record.editable) {
            toast.show(record.reason ?? strings.notEditable, "info");
            return;
        }
        // A panel's write to it is on its way (#98): an edit begun now would start from a value about to change.
        if (panelWrites.holds(record.info.key, record.info.path)) {
            if (toast.showingError)
                toast.announce(strings.saving);
            else
                toast.show(strings.saving, "saving");
            return;
        }
        revealStacked(record.element);
        closeActive(false, true);
        const ticket = ++openTicket;
        const { info } = record;
        const registered = widgets[info.type];
        const widget = registered ?? missingWidget(strings, info.type);
        const slot = session.slot(info.key, info.path);
        const committed = session.committedValue(info.key, info.path);
        let initial;
        if (committed) {
            initial = committed.value;
        }
        else if (TEXT_TYPES.has(info.type) || !registered) {
            initial = textValue(record, session.documents.get(info.key)?.payload);
        }
        else {
            // Popover widgets start from the stored value, never from the page's text. `data-edit-value` stands in only
            // when there is no stored value to read: the path is missing, or the fetch failed (which the next open retries).
            let stored;
            let failure;
            const mine = { record, ticket };
            opening = mine;
            try {
                const read = await session.document(info.key);
                stored = valueAtPath(read.payload, info.path);
                // A catch-up took a newer document after the read settled (`Session.document` hands a read it overtakes the
                // adopted one, but not one already settled). Nothing is typed yet and the page shows that document, so the
                // widget starts from it rather than being marked: a hold would ask about a value the editor never saw.
                const state = session.documents.get(info.key);
                if (state && state.version > read.version && state.payload !== undefined) {
                    stored = valueAtPath(state.payload, info.path);
                }
            }
            catch (error) {
                failure = { error };
            }
            finally {
                if (opening === mine)
                    opening = undefined;
                // From here to `active` (or giving up) runs in one go: the re-check runs after, and sees which.
                queueRecheck();
                // An open that gives up tells what it kept back; one that mounts keeps it.
                queueMicrotask(offerPending);
            }
            if (ticket !== openTicket || destroyed || !editing || !record.editable)
                return;
            // A swap replaced the element meanwhile.
            if (!record.element.isConnected || refuseBusy(record.element))
                return;
            initial = stored === undefined ? editValueAttribute(record) : stored;
            if (failure) {
                const message = errorMessage(failure.error, strings);
                if (initial === undefined) {
                    toast.show(format(strings.loadFieldFailed, { message }), "error");
                    return;
                }
                toast.show(format(strings.loadFieldFallback, { message }), "info");
            }
            updateBar();
        }
        const opened = {
            record,
            handle: undefined,
            closed: false,
            slot,
            cancel() {
                if (opened.closed)
                    return;
                if (active === opened)
                    closeActive(false);
                opened.closed = true;
                if (!opened.theirs || destroyed)
                    return;
                // An in-place widget puts its own text back only on Esc: a value still the editor's goes back on the field,
                // held or failed as before, and its conflict is not raised again for a toast the caller is about to replace.
                if (slot.state === "failed")
                    render(record, slot.failedValue);
                else
                    showTheirs(opened.theirs);
            },
        };
        /** A marked widget closed with nothing new to hold: the field shows the adopted value. */
        const showTheirs = (theirs) => {
            // A conflict already held is still to decide: raise it again (`save` re-holds it, sending nothing), since its
            // toast may be gone and only that toast offers Keep mine.
            if (slot.conflict) {
                void session.save(info.key, info.path, slot.failedValue);
                return;
            }
            // A value that failed to save is still the editor's, and the field keeps showing it.
            if (slot.state === "failed")
                return;
            render(record, valueAtPath(theirs.payload, info.path), true);
            showField(record, "idle");
        };
        // A broken task (rule 8) starts afresh; the popover takes a ready entry over, and the toast offering it goes.
        lifecycleStep({ type: "popoverOpened", slotId: slot.id });
        /** A popover that settles lets go of the slot's task (rule 3): the core decides how. */
        const letGoOfTask = (committed) => {
            lifecycleStep({ type: committed ? "popoverCommit" : "popoverCancel", slotId: slot.id });
        };
        const context = {
            element: record.element,
            field: { ...info, options: info.options ? [...info.options] : undefined },
            value: initial,
            get unsaved() {
                return slot.state === "failed";
            },
            async commit(next) {
                if (opened.closed)
                    return;
                if (active === opened)
                    closeActive(true);
                opened.closed = true;
                const settled = settleValue(slot, info.type, initial, opened.theirs, next, showTheirs);
                // A commit replaces whatever the slot's task would have written: its ready value is this one, or it is stopped.
                letGoOfTask(true);
                await settled;
            },
            cancel() {
                if (opened.closed)
                    return;
                // Esc stops an upload or a job and writes nothing; a ready value stays ready.
                letGoOfTask(false);
                if (active === opened)
                    closeActive(true);
                opened.closed = true;
                if (opened.theirs && !destroyed)
                    showTheirs(opened.theirs);
            },
            announce: (message) => toast.announce(message),
            continueInBackground(task) {
                // No orphans (rule 7): a popover already closed, or a destroyed mount, owns nothing.
                if (opened.closed) {
                    tasks.orphan(slot.id, task);
                    return;
                }
                if (active === opened)
                    closeActive(true);
                opened.closed = true;
                if (destroyed) {
                    tasks.orphan(slot.id, task);
                    return;
                }
                // Rule 1: the core claims the slot; a task ready at hand-over is the editor leaving with it.
                tasks.handOver(task, {
                    slotId: slot.id,
                    key: info.key,
                    path: info.path,
                    fieldType: info.type,
                    label: info.label ?? info.path,
                    initial,
                    ...(opened.theirs ? { theirs: opened.theirs } : {}),
                });
            },
            get background() {
                const entry = tasks.get(slot.id);
                return entry ? tasks.task(entry) : undefined;
            },
        };
        provideMediaOptions(context, mediaOptions);
        // The default media widget uploads through this editor's client, and reads and fills its render cache.
        provideMediaServices(context, {
            client,
            ...(renderer
                ? {
                    resolve: (ids) => renderer.resolve(info.key, ids),
                    remember: (media) => renderer.remember(info.key, media),
                }
                : {}),
        });
        if (dropped && isMedia(record))
            provideDroppedFile(context, dropped);
        // Discard upload (rule 3): the slot's task goes, a ready value unsaved. The widget stays open.
        provideDiscardBackground(context, () => {
            if (!opened.closed)
                lifecycleStep({ type: "discardUpload", slotId: slot.id });
        });
        // The first value seen with nothing of the editor's on the way is what the page rendered.
        if (isMedia(record) && !committed)
            renders?.noteHost(record.element, initial);
        // An error toast stays until dismissed or resolved (a failed save's Retry, a conflict's choice): an info toast
        // replacing it would take the unsaved change out of view when it hides itself.
        provideStrings(context, strings);
        provideStatus(context, (message) => {
            if (toast.showingError)
                toast.announce(message);
            else
                toast.show(message, "info");
        });
        active = opened;
        // The popover shows the slot's task: its veil goes while it is open.
        queueVeils();
        editedIn.set(slot, record.element);
        record.element.classList.add("cms-field--editing");
        try {
            opened.handle = widget.mount(context);
            if (!opened.closed)
                opened.handle.focus?.();
        }
        catch (error) {
            closeActive(true);
            toast.show(errorMessage(error, strings), "error");
        }
        // A field edited in place takes text where focus already is: B12 reads it again.
        queueFocusSync();
    }
    function setEditing(next) {
        editing = next;
        bar.hidden = !next;
        enterButton.hidden = next;
        if (next)
            barObserver?.observe(bar);
        else {
            barObserver?.unobserve(bar);
            // Review round 10 finding 2: a sheet opened while not editing clears the plain bar, not the last row's height.
            chrome.style.removeProperty("--cms-bar-h");
        }
        if (next) {
            itemTools.edit();
            for (const record of fields)
                attachRecord(record);
            for (const list of lists)
                attachListRecord(list);
            attachGroups();
            rowDispatch({ type: "edit", lists: [], focus: undefined, typing: false, compact: compactNow() });
            syncRowLists();
            // After the dressing (review round 8): the rows it redraws resolve against dressed fields, so a sheet open
            // outside editing never shows a false Not on this page or spends the off-page warning.
            readiness.dispatch({ type: "edit" });
            enterButton.blur();
            syncMediaChrome();
        }
        else {
            openTicket += 1;
            editEpoch += 1;
            dropRefreshes();
            closeActive(false, true);
            sheet.close(false);
            // Nothing uploads or waits while not editing: Done drops what is left (failed tasks; ready values the editor
            // chose not to save), and their toasts.
            lifecycleStep({ type: "done" });
            // Every check ends, and Go to field with editing.
            readiness.dispatch({ type: "done" });
            // Show what's missing goes to Go to field, which exists only while editing: its toast goes with Done.
            if (heldToastToken !== undefined)
                toast.hideIf(heldToastToken);
            heldToastToken = undefined;
            follow.hovered = undefined;
            follow.focused = undefined;
            follow.hoverHeld = false;
            dropLabels();
            syncBadge();
            // Not editing: no guard, no veil (§8.7), no sign.
            syncMediaChrome();
            syncSigns();
            itemTools.done();
            for (const record of fields)
                record.detach?.();
            for (const list of lists)
                list.detach?.();
            for (const group of groups)
                group.detach?.();
            // Done gives every stack back but its epoch: the next Edit starts on the item holding focus, else the first (Q2),
            // and a write pressed before Done never matches an epoch of the next session (F4).
            for (const [id, state] of stacks)
                stacks.set(id, stackStep(state, { type: "done" }).state);
            // B17: the row is emptied (chips, Tab stop, ring, drag) and B3's observer let go; the bar is hidden, not removed.
            rowDispatch({ type: "done" });
            stopRatios();
            rowReturn = undefined;
            stackRow.update(undefined);
            // Not editing: this check watches nothing, so the watch lets go of every outline it held.
            outlines.check();
            enterButton.focus();
        }
    }
    /**
     * Decides every group's members from the fields the chrome dresses now and draws it, and queues the crossing check.
     * The only place membership changes (G12): a field whose document the editor no longer has isn't a member.
     */
    function attachGroups() {
        // A group that is drawn, goes or changes members moves outlines: one scheduled check per change.
        const recheck = () => outlines.schedule();
        const memberOf = (element) => {
            const record = byElement.get(element);
            return record && withoutDocument.has(record) ? undefined : record;
        };
        for (const group of groups)
            attachGroup(group, memberOf, groupWarnings, recheck);
        outlines.schedule();
    }
    /** Dresses a field and shows its slot's state, which may have changed while it was undressed (a save after Done). */
    function attachRecord(record) {
        descriptions.append(record.description);
        attach(record, strings.pressEnterToEdit);
        if (isMedia(record)) {
            checkMediaField(record.element, mediaWarnings);
            // data-cms-empty goes on with the field's dressing and comes off with it, whichever part lets go first.
            const giveBack = markEmpty(record.element, strings.mediaAdd, strings.mediaAddVideo);
            const undress = record.detach;
            record.detach = () => {
                giveBack();
                undress?.();
            };
        }
        showField(record, session.slot(record.info.key, record.info.path).state);
    }
    /**
     * Whether `list` is nested now: inside an item of a list the chrome dresses (its outer list's document is editable).
     * Under a list the editor can't edit, it is top-level. Reads only: writes nothing to any record (round 3 finding 2).
     */
    function nestedNow(list) {
        if (!list.insideItem)
            return false;
        const outer = list.element.parentElement?.closest("[data-edit-item]")?.closest("[data-edit-list]");
        const outerRecord = lists.find((other) => other.element === outer);
        return outerRecord !== undefined && session.documents.get(outerRecord.info.key)?.access.edit === true;
    }
    /**
     * Writes `nestedNow` to the list's own record, at each attach of the list itself, as the outer list's access can
     * change. Never for another record (E5): a record's `nested` changes only with its own attach, so it always matches
     * the chrome it carries.
     */
    function settleNested(list) {
        if (list.insideItem)
            list.nested = nestedNow(list);
    }
    /**
     * How a list is dressed (rulings on #28, 2026-11-15 and 2026-11-18):
     * - a list inside another list's item gets no list chrome: its fields are cells of the outer item's row;
     * - every copy of a list on the page gets list chrome, and a change shows in all of them;
     * - keyed items get the full toolbar when their fields are addressed by key too;
     * - keys are the content's (`keyedItems`, `addListKeys`): the chrome never invents one for a stored item. A list
     *   with an item rendered without a key keeps the one outline and grid with no list actions, and the console tells
     *   the site's developer why.
     */
    function attachListRecord(list) {
        list.detach?.();
        settleNested(list);
        if (list.nested || session.documents.get(list.info.key)?.access.edit !== true)
            return;
        if (list.info.keyBy === "value") {
            attachValueList(list);
            return;
        }
        if (list.info.badLayout !== undefined) {
            warnList(list, "layout", `${list.id} has data-edit-list-layout="${list.info.badLayout}", a layout the chrome doesn't know ("stack" is the one). It is dressed as a plain list. See docs/chrome.md → Lists.`);
        }
        const unkeyed = list.items.some((item) => item.itemKey === undefined);
        const byPosition = unkeyed ? undefined : fieldByPosition(list);
        if (unkeyed || byPosition !== undefined) {
            if (!warned.has(list.id)) {
                warned.add(list.id);
                // One warning per list (ruled in review round 1, E): items that carry a value (a list of strings) get the
                // value-list hint in this one, never a second warning.
                const byValue = list.items.some((item) => item.value !== undefined)
                    ? ` For a list of unique strings, give it edit.list(path, { keyBy: "value" }) instead: see docs/chrome.md → Lists → Value lists.`
                    : "";
                console.warn(unkeyed
                    ? `[yl-editor] ${list.id} has no Add, Remove or Move: its items have no _key, so an edit can't be tied to an item. Give each item a _key to turn them on. See docs/chrome.md → Lists.${byValue}`
                    : `[yl-editor] ${list.id} has no Add, Remove or Move: its field ${byPosition} is addressed by position inside a keyed item. Render an item's fields with editable(docKey).itemFields(path, item, index). See docs/chrome.md → Lists.`);
            }
            dressList(list, {
                actions: false,
                canAdd: false,
                canUndo: false,
                add() { },
                undo() { },
                act() { },
                dragStart: () => false,
                drop: async () => false,
            });
            return;
        }
        dressList(list, {
            actions: true,
            canAdd: options.lists?.[list.id]?.newItem !== undefined,
            canUndo: removals.some((removal) => removal.listId === list.id),
            undo: () => void undoRemoval(list.id, undefined, list),
            add: () => void addItem(list),
            act: (item, action, pressed, focusOn) => void actOnItem(list, item, action, pressed, focusOn),
            dragStart: () => !refuseBusy(list.element),
            drop: (item, place, putBack) => dropItem(list, item, place, putBack),
        });
    }
    /**
     * Which item shows its toolbar, for every list of the mount (#105, item-tools.ts). Told: Edit and Done (before the
     * lists let go), a refresh's undressing and dressing, and `destroy()` (after they have). The lists tell it the rest.
     */
    const itemTools = createItemTools({
        escapeTaken: () => active !== null ||
            (opening !== undefined && opening.ticket === openTicket) ||
            sheet.isOpen ||
            lists.some((list) => list.dragging() || stackRow.dragging(list.id)) ||
            stackRow.node.contains(document.activeElement),
    });
    // The mount starts editing (`editing` is true until Done).
    itemTools.edit();
    /** Lists the console has already warned about. */
    const warned = new Set();
    /** Value-list warnings already given, as `<list id> <kind>`: once per list per mount (#68, checklist item 8). */
    const listWarnings = new Set();
    function warnList(list, kind, message) {
        const id = `${list.id} ${kind}`;
        if (listWarnings.has(id))
            return;
        listWarnings.add(id);
        console.warn(`[yl-editor] ${message}`);
    }
    // ---------- Stacked lists (#83; the rules are list-stack-core.ts's and list-stack-row-core.ts's, the drawing
    // list-stack.ts's (the frame in the host list) and list-stack-row.ts's (the index in the bar)) ----------
    // Invariants:
    // - One copy per id (D9, E5): of the lists declaring `stack` with one `docKey:path`, only the one `stackCopy` picks
    //   from the markup is dressed (`dressList`, at every scan, swap and refresh); the others get no list chrome at all,
    //   no hide rule, and one `console.warn` per list per mount (`warnList`). Layout and access never decide which.
    // - One core state per list, keyed by its id (`docKey:path`), stepped through its one dressed copy, so the epoch a
    //   write captured is the list's. Done steps every
    //   state with `done`: all of it goes back but the epoch, which only grows for the mount's lifetime (F4), so an Add,
    //   Duplicate or Undo captured in one editing session never takes the item in the next. Bound: one entry per list id
    //   the mount has dressed, kept across Done and dropped with the mount. Not editing, nothing steps a state.
    // - Every change of what is current goes through `stackDispatch`, which steps the core and carries out its effects:
    //   `show` on the dressed copy (`liveStack`), the announcement and the widget, then `syncRow`. A re-dress is a `dress` event,
    //   so Discard, Restore, catch-up, swap, refresh, Move and a refused write keep current on its key (P22, P23), and
    //   the phone's tools as they were (B24: no tools-hold).
    // - The row (B1): one node, made with the bar. Which list it shows is one row-core state (`rowState`), stepped only by
    //   `rowDispatch`, from: Edit and Done; the dressed stacked lists (`syncRowLists`, after a dressing, coalesced in one
    //   microtask and skipped in a refresh's undressed gap, so a swap's or a refresh's detach-then-dress never reads as
    //   the list leaving); the ratios of one IntersectionObserver (B3, B19, on the dressed copy only); focus (`syncFocus`, one coalesced
    //   microtask per focus change or field open: the list holding it, B20, and whether it takes text, B12; read only
    //   where focus has settled: on a focusin, or a focusout with no `relatedTarget`, focus gone nowhere, as Safari's
    //   click on a non-focusable area leaves it. A focusout naming where focus goes is half a move whose focusin follows,
    //   and the browser runs microtasks between them with focus on the body: synced there, the core would see "no list,
    //   not typing" for an instant (review round 7 finding 1)); a press in a stacked list (B20); the bar's breakpoint
    //   (B23, `matchMedia`). An undoable removal holds nothing (D8).
    //   Its one effect: the row moved off list `was`, whose phone tools close (B23).
    // - `syncRow` is the row's one feeder: it hands the row a view of the shown list's dressed copy (its live record, the
    //   core's current item and tools, the layout), rings that list's frame and no other (B2), and offers the skip button
    //   only while the row would have a button for it (B21). Mid-swap, with the shown list not dressed, it leaves the row
    //   as drawn. O(lists + items).
    // - The skip button (review round 8 finding 2) is rendered only on the list the row is about
    //   (`rowState.chosen`), so its Enter always lands (B4): it comes and goes with B2, B3 and B20 through `syncRow`,
    //   which every row step ends in. `chosen` and not `shown`: B12 hides the row while a phone's text field has focus,
    //   and Tab from that field must still reach the button (focus on it ends the typing, so the row shows again).
    // - Nothing of the chrome's root stays over a field in an item the stack hides (review round 8 finding 3): every
    //   change of current (`show`) asks the veils again (`queueVeils`, one microtask) and `syncVeils` skips such fields;
    //   the badge on one is hidden. The open widget is closed by a switch (P18); every other change of current takes
    //   its item away (Remove, a re-dress without it) or lands only with no widget open (F4). A field in a hidden item
    //   can't be hovered, focused or dragged over (visibility: hidden takes no pointer and no focus), so nothing else
    //   places a chrome-root overlay from its rect.
    // - The row calls back by ids (`rowHost`), resolved to a live record when the call comes (B16). A dress of the list a
    //   chip drag runs in cancels the drag and says the list is busy (B16).
    // - Focus: B14, focus in the row while it shows list X counts as free for X (`focusIsFree`). B15 is the row's own.
    //   B22: `rowReturn` is held only from Enter on a skip button until focus leaves the row; Escape in the row goes to
    //   the field it came from if its item is still current, else to the current item's first dressed field (E3).
    //   E3: Enter on the current chip and that way back take only a dressed, editable field (`firstDressedField`), the
    //   first in page order; with none, Enter moves no focus and the way back reports nothing (Escape falls through).
    // - E1: a landing (`landed`) of an undo goes to `liveStack(id)`, never to the copy the undo resolved: with D9 only
    //   that copy has a stack, and a plain copy may come first in markup. Round 2 finding 6: the announcement and focus
    //   then follow the stack's restored item as well (`focusTools` finds no toolbar there: the row keeps focus), unless
    //   the undo was pressed in a plain copy (its Undo, or Ctrl/⌘+Z in it): they stay there (round 3 finding 1).
    // - E5 (supersedes E4): which copy is the stack is decided from the markup alone (`stackCopy`): a copy not inside a
    //   list item (`insideItem`, fixed at scan) beats one inside an item, markup order within each group; an in-item copy
    //   only with no top-level copy and not nested now (`nestedNow`, read-only, so a copy no attach has reached yet is
    //   ranked on its real status: round 3 finding 2). Access never moves the stack between top-level copies. `nested` is
    //   written only by a record's own attach (`settleNested` in `attachListRecord`), so it always matches the chrome the
    //   record carries (round 2 finding 3). Claim: one copy per id carries `stack` at any time. Release: dressing the
    //   chosen copy first detaches any other copy of the id still carrying `stack`; a copy not chosen is never dressed.
    //   `stacks`, the row and the ratio observer are keyed by id (the observer by element), so the detached copy's
    //   release (its own nodes and classes, `unobserveRatio` of its element, `queueRowLists`) never touches the chosen one's.
    //   Known limit: two in-item copies with no top-level copy, whose outer lists' access changes, may re-pick.
    // - Bounds: one IntersectionObserver (created at the first stacked dressing, disconnected by Done and the disposer),
    //   one focusin, one focusout and one pointerdown listener on the document and one `change` listener on the media
    //   query, for the mount's lifetime.
    // - Undo (D8): the row has none. A stacked list's removal is undone as any removal, by the notice's Undo or Ctrl/⌘+Z,
    //   which also works with focus in the row (it undoes the list the row shows): the shortcut listens on the scanned
    //   root and on the chrome's root, which an `options.root` host keeps outside it.
    // - F5 (review round 10 finding 3): with duplicate `_key`s the first item with the current id is the current one
    //   (`isCurrentItem`); every other item, its duplicates included, is hidden (`hiddenInStack`).
    // - B18: one ResizeObserver on the bar for the mount's lifetime writes its height as `--cms-bar-h` on the chrome root
    //   (the sheet clears a taller bar), only while editing: Done unobserves the bar and removes the property, so a sheet
    //   opened while not editing clears the plain bar's controls; Edit observes again and the first callback writes it. No stack list reads the bar (B10): its frame is CSS over the list's own box.
    // - Focus into a stacked item shows that item first (P17): Go to field takes readiness's `focusTarget` (exact path).
    // - B10: a stack's frame is the list's own box inset by the pad; nothing here reads or watches the list's ancestors,
    //   the window or the bar for it. D5: only a mouse drags a chip; a pen or a finger reorders with Earlier and Later.
    const stacks = new Map();
    const stackIds = (list) => list.items.map(stackId);
    const stackCurrent = (list) => stacks.get(list.id)?.current;
    /** How many choices the editor has made in this list: a write that began before the last one can't take the item. */
    const stackEpoch = (list) => stacks.get(list.id)?.epoch ?? 0;
    /** The dressed copy of list `id`, live now: the one (D9). */
    const liveStack = (id) => copiesOf(id).find((copy) => copy.stack);
    /** Whether `node` is inside a dressed stacked list. */
    const inStack = (node) => lists.some((list) => list.stack && list.element.contains(node));
    /** The item a stacked list shows: the first with the current id (F5: a duplicate `_key` after it stays hidden). */
    const currentItemOf = (list) => {
        const id = stackCurrent(list);
        return id === undefined ? undefined : list.items.find((item) => stackId(item) === id);
    };
    /** Whether `node` is inside an item of a dressed stacked list that isn't current: the chrome hides it (R3). */
    function hiddenInStack(node) {
        return lists.some((list) => {
            if (list.stack === undefined || !list.element.contains(node))
                return false;
            const shown = currentItemOf(list);
            return list.items.some((item) => item !== shown && item.element.contains(node));
        });
    }
    function stackDispatch(list, event) {
        const before = stacks.get(list.id) ?? initialStack;
        const { state, effects } = stackStep(before, event);
        // A step that changes nothing stores nothing.
        if (state !== before)
            stacks.set(list.id, state);
        for (const effect of effects) {
            if (effect.type === "show") {
                liveStack(list.id)?.stack?.show(effect.id);
                // Review round 8 finding 3: nothing of the chrome's root stays painted over a field the switch hid.
                queueVeils();
                queueSigns();
                if (follow.hovered && hiddenInStack(follow.hovered))
                    follow.hovered = undefined;
                if (follow.focused && hiddenInStack(follow.focused))
                    follow.focused = undefined;
                syncBadge();
            }
            else if (effect.type === "close-widget")
                closeActive(false, true);
            else if (effect.type === "announce") {
                const item = list.items.find((entry) => stackId(entry) === effect.id);
                if (item) {
                    toast.announce(format(strings.stackSwitched, {
                        item: itemName(list, item, strings),
                        position: list.items.indexOf(item) + 1,
                        count: list.items.length,
                    }));
                }
            }
        }
        syncRow();
    }
    // ---------- The row: which list, and its view ----------
    const compactQuery = typeof matchMedia === "function" ? matchMedia("(max-width: 40em)") : undefined;
    const compactNow = () => compactQuery?.matches === true;
    let rowState = rowStep(initialRow, {
        type: "edit",
        lists: [],
        focus: undefined,
        typing: false,
        compact: compactNow(),
    }).state;
    /** B22: where Escape in the row returns, held from Enter on a skip button until focus leaves the row. */
    let rowReturn;
    function rowDispatch(event) {
        const { state, effects } = rowStep(rowState, event);
        rowState = state;
        for (const effect of effects) {
            // B23: the row moved off a list (hidden, or to another): that list's phone tools close.
            const was = effect.was === undefined ? undefined : liveStack(effect.was);
            if (was)
                stackDispatch(was, { type: "closeTools" });
        }
        syncRow();
    }
    function syncRow() {
        if (destroyed)
            return;
        const shown = rowState.shown;
        for (const list of lists) {
            if (!list.stack)
                continue;
            list.stack.ring(list.id === shown);
            // Review round 8 finding 2: the skip button only on the list the row is about, so its Enter always lands (B4).
            list.stack.skip(list.id === rowState.chosen && rowHasButton(list, list.stack.canAct, list.stack.canAdd));
        }
        if (shown === undefined) {
            stackRow.update(undefined);
            return;
        }
        const record = liveStack(shown);
        // Mid-swap no copy is dressed: the row stays as drawn until the dressing ends.
        if (!record?.stack)
            return;
        const state = stacks.get(shown);
        stackRow.update({
            record,
            canAct: record.stack.canAct,
            canAdd: record.stack.canAdd,
            current: state?.current,
            toolsOpen: state?.toolsOpen ?? false,
            compact: rowState.compact,
        });
    }
    /** The dressed stacked lists, by id, in page order (one copy each, D9). */
    const stackedIds = () => lists
        .filter((list) => list.stack)
        .sort(byPageOrder)
        .map((list) => list.id);
    let rowListsQueued = false;
    function syncRowLists() {
        rowListsQueued = false;
        // A refresh's gap between its scan and its dress has no list dressed: its `dress()` syncs again (B1, no flicker).
        if (destroyed || !editing || undressed)
            return;
        const ids = stackedIds();
        if (ids.join("\n") !== rowState.lists.join("\n"))
            rowDispatch({ type: "lists", lists: ids });
        // Without an IntersectionObserver every list counts as on screen.
        if (typeof IntersectionObserver === "undefined")
            for (const id of ids)
                if (rowState.ratios[id] === undefined)
                    rowDispatch({ type: "ratio", id, ratio: 1 });
        syncFocus();
    }
    const queueRowLists = () => {
        if (rowListsQueued)
            return;
        rowListsQueued = true;
        queueMicrotask(syncRowLists);
    };
    // B3, B19: one observer for every dressed stacked list.
    let ratioObserver;
    const RATIO_STEPS = Array.from({ length: 101 }, (_, index) => index / 100);
    function observeRatio(list) {
        if (typeof IntersectionObserver === "undefined")
            return;
        ratioObserver ??= new IntersectionObserver((entries) => {
            if (!editing || destroyed)
                return;
            syncRowLists();
            for (const entry of entries) {
                const owner = lists.find((record) => record.stack && record.element === entry.target);
                if (!owner)
                    continue;
                const viewport = entry.rootBounds?.height ?? window.innerHeight;
                const ratio = onScreen(entry.intersectionRect.height, entry.boundingClientRect.height, viewport);
                rowDispatch({ type: "ratio", id: owner.id, ratio });
            }
        }, { threshold: RATIO_STEPS });
        ratioObserver.observe(list.element);
    }
    function unobserveRatio(list) {
        ratioObserver?.unobserve(list.element);
    }
    function stopRatios() {
        ratioObserver?.disconnect();
        ratioObserver = undefined;
    }
    disposer.add(stopRatios);
    // B12, B20: which stacked list holds focus, and whether it takes text.
    const TEXTLESS = new Set(["button", "checkbox", "radio", "submit", "reset", "file", "image", "range", "color"]);
    const takesText = (node) => node instanceof HTMLElement &&
        (node.isContentEditable ||
            node instanceof HTMLTextAreaElement ||
            (node instanceof HTMLInputElement && !TEXTLESS.has(node.type)));
    function syncFocus() {
        focusQueued = false;
        if (!editing || destroyed)
            return;
        const focused = document.activeElement;
        const inRow = focused !== null && stackRow.node.contains(focused);
        if (!inRow)
            rowReturn = undefined;
        let id;
        if (inRow)
            id = stackRow.shows();
        else if (focused && focused !== document.body) {
            id = lists.find((list) => list.stack && list.element.contains(focused))?.id;
            // B20: focus in the open widget of a field of a stacked list is that list's.
            if (id === undefined && active && chrome.contains(focused))
                id = lists.find((list) => list.stack && list.element.contains(active?.record.element ?? null))?.id;
        }
        const typing = takesText(focused);
        if (id !== rowState.focus || typing !== rowState.typing)
            rowDispatch({ type: "focus", id, typing });
    }
    let focusQueued = false;
    const queueFocusSync = () => {
        if (focusQueued)
            return;
        focusQueued = true;
        queueMicrotask(syncFocus);
    };
    disposer.listen(document, "focusin", queueFocusSync, { capture: true });
    // A focusout naming where focus goes leaves the sync to that focusin (review round 7 finding 1); one to nowhere is
    // focus leaving, with no focusin to follow.
    disposer.listen(document, "focusout", (event) => {
        if (event.relatedTarget === null)
            queueFocusSync();
    }, { capture: true });
    disposer.listen(document, "pointerdown", (event) => {
        if (!editing || !(event.target instanceof Element))
            return;
        const target = event.target;
        const list = lists.find((record) => record.stack && record.element.contains(target));
        if (list)
            rowDispatch({ type: "press", id: list.id });
    }, { capture: true });
    if (compactQuery)
        disposer.listen(compactQuery, "change", () => {
            if (!editing)
                return;
            // D1: a flip between the phone's row and the wide row closes the phone's tools.
            for (const id of stackedIds()) {
                const list = liveStack(id);
                if (list)
                    stackDispatch(list, { type: "flip" });
            }
            rowDispatch({ type: "compact", on: compactNow() });
        });
    /** The row's presses, by ids; each resolves the live record when it comes (B16). */
    const rowHost = {
        switchTo(id, item) {
            const list = liveStack(id);
            if (list)
                stackDispatch(list, { type: "switch", id: item });
        },
        openTools(id) {
            const list = liveStack(id);
            if (list?.stack)
                stackDispatch(list, { type: "openTools", canAct: list.stack.canAct });
        },
        closeTools(id) {
            const list = liveStack(id);
            if (list)
                stackDispatch(list, { type: "closeTools" });
        },
        add(id) {
            const list = liveStack(id);
            if (list)
                void addItem(list);
        },
        act(id, itemId, action, pressed) {
            const list = liveStack(id);
            const item = list?.items.find((entry) => stackId(entry) === itemId);
            if (list && item)
                void actOnItem(list, item, action, pressed);
        },
        dragStart(id) {
            const list = liveStack(id);
            return list !== undefined && !refuseBusy(list.element);
        },
        async drop(id, itemId, place) {
            const list = liveStack(id);
            const item = list?.items.find((entry) => stackId(entry) === itemId);
            if (!list || !item)
                return false;
            return dropItem(list, item, place, () => true);
        },
        focusFirstField(id, itemId) {
            const item = liveStack(id)?.items.find((entry) => stackId(entry) === itemId);
            if (item)
                firstDressedField(item)?.focus();
        },
        back(id) {
            const held = rowReturn;
            if (!held || held.list !== id)
                return false;
            const list = liveStack(id);
            const current = list && currentItemOf(list);
            if (!list || !current)
                return false;
            const from = held.from;
            if (from?.isConnected && current.element.contains(from)) {
                from.focus();
                return true;
            }
            // E3: no dressed field to go back to: nothing to report, so Escape falls through as with no held return.
            const first = firstDressedField(current);
            first?.focus();
            return first !== undefined;
        },
    };
    /**
     * E3: the item's first dressed, editable field in page order (`detach` set, as readiness's `focusTarget`), never a
     * locked or undressed one; undefined when it has none. Page order and not the records' order: a rescan appends.
     */
    function firstDressedField(item) {
        let first;
        for (const record of fields) {
            if (record.detach === undefined || !record.editable || !item.element.contains(record.element))
                continue;
            if (!first || first.compareDocumentPosition(record.element) & Node.DOCUMENT_POSITION_PRECEDING)
                first = record.element;
        }
        return first;
    }
    /** A field of a stacked list's item the editor is about to reach by Go to field or an open: its item shows first (P17). */
    function revealStacked(element) {
        for (const list of lists) {
            if (!list.stack || !list.element.contains(element))
                continue;
            const item = list.items.find((entry) => entry.element.contains(element));
            if (item && stackCurrent(list) !== stackId(item))
                stackDispatch(list, { type: "switch", id: stackId(item) });
        }
    }
    /** Dresses a list: a stacked one through the core (Edit on its first dressing, a re-dress after), any other as before. */
    function dressList(list, handlers) {
        if (list.info.layout !== "stack") {
            attachList(list, strings, handlers, itemTools);
            return;
        }
        // D9, E5: one copy of a stacked list in the editor's render, picked from the markup alone (`stackCopy`); any other
        // is left as the host rendered it.
        if (stackCopy(list.id) !== list) {
            warnList(list, "stack-copy", `${list.id} is declared data-edit-list-layout="stack" more than once on this page. Only the first copy is dressed as a stack; the others get no list chrome. Render one copy of a stacked list while editing. See docs/chrome.md → Lists.`);
            return;
        }
        // Any other copy still dressed as the stack gives its markup back before this one is dressed: never two stacks.
        for (const other of lists)
            if (other !== list && other.id === list.id && other.stack)
                other.detach?.();
        // B16: a dress of the list a chip drag runs in ends the drag, and the editor hears why.
        if (stackRow.dragging(list.id)) {
            stackRow.cancelDrag();
            toast.announce(strings.listBusy);
        }
        const ids = stackIds(list);
        if (stacks.get(list.id)?.started) {
            stackDispatch(list, { type: "dress", ids });
        }
        else {
            const focused = list.items.find((item) => item.element.contains(document.activeElement));
            stackDispatch(list, { type: "edit", ids, focused: focused && stackId(focused) });
        }
        const host = {
            current: stacks.get(list.id)?.current,
            toRow: (from) => {
                // B4: only while the row shows this list (B12 may hide it).
                if (stackRow.shows() !== list.id)
                    return;
                rowReturn = { list: list.id, from };
                stackRow.focusStop();
            },
            warn: (kind, message) => warnList(list, kind, message),
            warned: (kind) => listWarnings.has(`${list.id} ${kind}`),
        };
        attachStack(list, strings, handlers, host);
        observeRatio(list);
        const undress = list.detach;
        list.detach = () => {
            unobserveRatio(list);
            undress?.();
            queueRowLists();
        };
        syncRow();
        queueRowLists();
    }
    /** An item a value list skips: `inert` itself or inside an `inert` element (the host's filter decides, markup only). */
    const isInert = (item) => item.element.closest("[inert]") !== null;
    /**
     * How a value list is dressed (#68, contract D2 and checklist items 1, 3, 6 and 8): its markup decides, at every
     * scan, attach, swap and refresh. The chrome orders only items that are on the page, stored and not `inert`; every
     * other item is left as rendered. Anything that makes a move ambiguous leaves the list with its outline and no
     * actions, and the console says why, once per list per mount. Needs the stored array: until the session has it, the
     * list shows its outline only and is dressed again when it arrives.
     */
    function attachValueList(list) {
        const { key, path } = list.info;
        const payload = session.documents.get(key)?.payload;
        if (payload === undefined) {
            // One read per document (the session shares it); dressed again only once it has a payload, so this can't loop.
            session.document(key).then(() => {
                const ready = session.documents.get(key)?.payload !== undefined;
                if (ready && !destroyed && editing && lists.includes(list) && list.element.isConnected)
                    attachListRecord(list);
            }, () => undefined);
        }
        const raw = payload === undefined ? undefined : valueAtPath(payload, path);
        if (payload !== undefined && !Array.isArray(raw)) {
            warnList(list, "no-array", `${list.id} holds no array, so its items can't move. See docs/chrome.md → Lists → Value lists.`);
        }
        const stored = new Set(Array.isArray(raw) ? raw.filter((entry) => typeof entry === "string") : []);
        const ignored = [...list.info.ignored, ...(options.lists?.[list.id]?.newItem !== undefined ? ["newItem"] : [])];
        if (ignored.length > 0) {
            warnList(list, "ignored", `${list.id} ignores ${ignored.join(", ")}: a value list has no Add, Duplicate or Remove (its values come from your documents). See docs/chrome.md → Lists → Value lists.`);
        }
        let actions = true;
        const refuse = (kind, message) => {
            actions = false;
            warnList(list, kind, `${list.id} has no Move: ${message} See docs/chrome.md → Lists → Value lists.`);
        };
        if (list.info.order === "data") {
            refuse("order-data", 'order: "data" with keyBy: "value" leaves the order to you, so there is nothing to move.');
        }
        if (list.items.some((item) => item.value === undefined)) {
            refuse("no-value", "an item has no data-edit-item-value. Render each item with edit.item(path, value, index).");
        }
        if (list.items.some((item) => item.value === "")) {
            refuse("empty-value", "an item has an empty value. Store only non-empty values (uniqueItems).");
        }
        const values = list.items.flatMap((item) => (item.value ? [item.value] : []));
        if (new Set(values).size !== values.length) {
            refuse("same-value", "two items have the same value, so a move can't tell them apart. Store each value once (uniqueItems).");
        }
        if (list.items.some((item) => item.element.matches("a, button, label, select, textarea, summary"))) {
            refuse("interactive", "an item element is itself interactive (a link, button or label), so it can't hold a toolbar. Put edit.item on a wrapper.");
        }
        const writer = fields.find((record) => record.info.key === key &&
            (record.info.path === path ||
                record.info.path.startsWith(`${path}.`) ||
                record.info.path.startsWith(`${path}[`)));
        if (writer) {
            refuse("second-writer", `the field ${writer.info.path} writes the same array, a second writer. Edit the list in one place.`);
        }
        if (list.items.some(isInert)) {
            warnList(list, "inert", `${list.id} has an inert item: it gets no toolbar and isn't a neighbour for a move (a filtered card). See docs/chrome.md → Lists → Value lists.`);
        }
        const orderable = list.items.filter((item) => item.value !== undefined && item.value !== "" && stored.has(item.value) && !isInert(item));
        const valueHandlers = {
            actions: actions && payload !== undefined,
            canAdd: false,
            canUndo: false,
            add() { },
            undo() { },
            act: (item, action, pressed, focusOn) => void moveValue(list, item, action, pressed, focusOn),
            dragStart: () => !refuseBusy(list.element),
            drop: (item, place, putBack) => dropItem(list, item, place, putBack),
            orderable,
        };
        attachList(list, strings, valueHandlers, itemTools);
    }
    /**
     * The first field inside the list's items addressed by position (`artists.2.name`), if any. After an add, remove
     * or move that address names another item, so such a list gets no list actions (ruled 2026-11-18): the site renders
     * an item's fields by key, with `editable(docKey).itemFields(path, item, index)`.
     */
    function fieldByPosition(list) {
        const prefix = `${list.info.key}:${list.info.path}.`;
        for (const item of list.items) {
            for (const node of item.element.querySelectorAll("[data-edit-field]")) {
                const address = node.dataset.editField ?? "";
                if (address.startsWith(prefix) && /^\d/.test(address.slice(prefix.length)))
                    return address.slice(list.info.key.length + 1);
            }
        }
        return undefined;
    }
    /**
     * D9, E5: the copy of stacked list `id` that is the stack, from the markup alone. A copy not inside any list item
     * (`insideItem`, from the scan) beats one inside an item; markup order decides within each group. An in-item copy is
     * the stack only when the page has no top-level copy and it isn't nested (its outer list isn't editable, #28),
     * worked out now (`nestedNow`, read-only), never from a record's `nested`, which only its own attach settles: a copy
     * a rescan or swap added and no attach has reached yet would read as not nested (round 3 finding 2). Access never
     * changes which top-level copy it is.
     */
    function stackCopy(id) {
        const stacked = lists
            .filter((list) => list.id === id && list.info.layout === "stack" && list.element.isConnected)
            .sort(byPageOrder);
        return stacked.find((list) => !list.insideItem) ?? stacked.find((list) => !nestedNow(list));
    }
    /** Every copy of a list on the page, in page order. */
    function copiesOf(id) {
        return lists.filter((list) => list.id === id && !list.nested && list.element.isConnected).sort(byPageOrder);
    }
    /** The value at the list's path, after the writes queued before this one. */
    async function storedAt(list) {
        return valueAtPath((await session.document(list.info.key)).payload, list.info.path);
    }
    /**
     * One array operation on the document's write chain. `build` sees the stored array at the moment the write goes out
     * (and the value at the path as it is, which may be no array), so an index is never stale. Resolves with the stored array after the write; null when the write landed but the
     * answer holds no array at the path (only the page can show that); undefined when nothing was written. A failure has
     * been shown, and a conflict catches the page up as the other actions do.
     */
    async function listWrite(list, action, build, 
    /** Runs on the document's write chain right after the write, before any save queued behind it starts. */
    onWritten) {
        const { key, path } = list.info;
        closeActive(false, true);
        let after;
        // On its way until it settles: a positional ready value doesn't save over it (rule 4).
        const onWay = `${key}:${path}`;
        listWritesOnWay.set(onWay, (listWritesOnWay.get(onWay) ?? 0) + 1);
        try {
            await lifecycle(action, key, guarded(key, async (expectedVersion) => {
                const current = await storedAt(list);
                const op = build(Array.isArray(current) ? current : [], current);
                if (!op)
                    return;
                const document = await client.array(key, path, op, { expectedVersion });
                session.applyWrite(expectedVersion, document);
                // Landed: a positional upload counting its index in this list may name another item now (rule 4).
                listLanded(key, path);
                // The marks on the list itself, and on items by position, go: each form its path may be written in (#102).
                for (const form of writtenPaths(path, document.payload))
                    readiness.dispatch({ type: "listWritten", key, path: form });
                // The draft moved: an open Publish sheet asks again about this document.
                readiness.dispatch({ type: "save", key });
                session.touch(key, [path]);
                updateBar();
                const stored = valueAtPath(document.payload, path);
                after = Array.isArray(stored) ? stored : null;
                onWritten?.();
            }));
        }
        catch (error) {
            // Shown by `lifecycle`. After a conflict the content is another editor's: no removal of it can be put back.
            if (isConflict(error))
                forgetRemovals(key);
            return { written: false, landing: "refused", conflict: isConflict(error) };
        }
        finally {
            const left = (listWritesOnWay.get(onWay) ?? 1) - 1;
            if (left <= 0)
                listWritesOnWay.delete(onWay);
            else
                listWritesOnWay.set(onWay, left);
            queueMicrotask(offerPending);
        }
        return after === undefined
            ? { written: false, landing: "nothing", conflict: false }
            : { written: true, stored: after };
    }
    /**
     * Move, Remove and Undo need no markup from the page: every item is keyed, so the chrome puts the items' own elements
     * in the stored order and takes out the ones no longer stored. Each item keeps a place the items hold now (or, for an
     * element Undo puts back, the place it was taken from), so markup between items stays where it is. Returns false when
     * the page can't show the stored list from what it has (the list is gone, an item has no element, or the items are
     * wrapped in markup of the host's), and the caller then asks the page. The caller has asked `landing`'s cell for the
     * arrange; the re-dress after it asks the same cell.
     */
    function arrangeList(list, stored, landing, restore) {
        if (!list.element.isConnected)
            return false;
        if (list.info.keyBy === "value")
            return arrangeValues(list, stored, landing);
        const elements = new Map();
        for (const item of list.items) {
            if (item.itemKey === undefined || elements.has(item.itemKey))
                return false;
            elements.set(item.itemKey, item.element);
        }
        if (restore) {
            if (elements.has(restore.key))
                return false;
            elements.set(restore.key, restore.element);
        }
        const order = stored.map(itemKeyOf);
        if (order.some((itemKey) => itemKey === undefined || !elements.has(itemKey)))
            return false;
        // The same key twice in the store: only the page knows which element is which.
        if (new Set(order).size !== order.length)
            return false;
        const parents = new Set([...elements.values()].map((element) => element.parentNode).filter(Boolean));
        if (restore)
            parents.add(restore.parent);
        if (parents.size > 1)
            return false;
        if (restore && !(restore.parent.isConnected && list.element.contains(restore.parent)))
            return false;
        // The element it sat before has gone too: only the page knows where it belongs among the host's own markup.
        if (restore && restore.next !== null && restore.next.parentNode !== restore.parent)
            return false;
        const nested = lists.filter((other) => other !== list && list.element.contains(other.element));
        for (const other of nested)
            other.detach?.();
        list.detach?.();
        // One place per item that stays, marked where it is now, plus the place a restored element came from.
        const places = [];
        // In the page's order as it is now. A drop's put-back has run by then (`onWritten`), so the dragged element is
        // where it started, unless the guard refused it: the sort covers that, and the items still end in stored order.
        const standing = [...list.items].sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
        for (const item of standing) {
            if (item.itemKey === undefined || !order.includes(item.itemKey))
                continue;
            const place = document.createComment("");
            item.element.before(place);
            places.push(place);
        }
        if (restore) {
            const place = document.createComment("");
            restore.parent.insertBefore(place, restore.next);
            const after = places.findIndex((other) => place.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
            places.splice(after < 0 ? places.length : after, 0, place);
        }
        for (const element of elements.values())
            element.remove();
        order.forEach((itemKey, index) => places[index]?.before(elements.get(itemKey)));
        for (const place of places)
            place.remove();
        rescanArranged(list, nested, landing);
        // The element Undo put back may still show a value since dropped: its own fields show what is stored.
        if (restore) {
            for (const record of fields) {
                const own = record.info.key === list.info.key && record.info.path.startsWith(`${list.info.path}[`);
                // A value still on its way is the editor's newest: rescanWithin has shown it.
                const committed = session.committedValue(record.info.key, record.info.path);
                if (own && !committed && restore.element.contains(record.element)) {
                    render(record, valueAtPath({ items: stored }, `items${record.info.path.slice(list.info.path.length)}`), true);
                }
            }
            showLanded(restore.mark, [restore.element]);
        }
        return true;
    }
    /**
     * A rearranged list's records go (by element: a rescan may already have made a newer one), and it is scanned anew.
     * After `destroy()` the arrangement was a content write: the records stay, so a later write still finds its copies,
     * and nothing is scanned or dressed. `landing` is what the arranging write came to.
     */
    function rescanArranged(list, nested, landing) {
        if (!may(landing, "dress"))
            return;
        lists = lists.filter((other) => other.element !== list.element && !nested.some((inner) => inner.element === other.element));
        rescanWithin([list.element], landing);
    }
    /**
     * Value arrange (#68, checklist item 4): the elements of the items the copy orders (stored, not `inert`) go in stored
     * order among the places they hold now. Stored values the copy doesn't show are skipped, items it shows but doesn't
     * store and inert ones stay where they are, and markup between items stays. False, so the page is asked instead,
     * when those items don't share one parent or two of them carry the same value.
     */
    function arrangeValues(list, stored, landing) {
        const ordered = list.items.filter((item) => item.value !== undefined && item.value !== "" && stored.includes(item.value) && !isInert(item));
        const values = ordered.map((item) => item.value);
        if (new Set(values).size !== values.length)
            return false;
        if (new Set(ordered.map((item) => item.element.parentNode)).size > 1)
            return false;
        const nested = lists.filter((other) => other !== list && list.element.contains(other.element));
        for (const other of nested)
            other.detach?.();
        list.detach?.();
        const standing = [...ordered].sort((a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
        const places = standing.map((item) => {
            const place = document.createComment("");
            item.element.before(place);
            return place;
        });
        // Duplicates in the store resolve to the first match, as the move does.
        const sorted = [...ordered].sort((a, b) => stored.indexOf(a.value) - stored.indexOf(b.value));
        for (const item of ordered)
            item.element.remove();
        sorted.forEach((item, index) => places[index]?.before(item.element));
        for (const place of places)
            place.remove();
        rescanArranged(list, nested, landing);
        return true;
    }
    /**
     * After a Move, Remove or Undo: every copy shows the stored order, from its own markup or from the page. After
     * `destroy()` only from its own markup: arranging it is a content write and dresses nothing, and no page is fetched
     * into the host's markup (ruled in review round 1, C).
     */
    async function settleCopies(id, key, stored, restores) {
        let needsPage = stored === null;
        if (stored !== null && may("written", "arrange")) {
            for (const copy of copiesOf(id)) {
                if (!arrangeList(copy, stored, "written", restores?.get(copy.element)))
                    needsPage = true;
            }
        }
        // A copy its own markup can't arrange needs the page: that landing's cell decides.
        if (needsPage && may("needs-page", "page"))
            await swapLists(key);
    }
    /**
     * Add and Duplicate need the host's markup for an item that didn't exist: the chrome asks the page again and swaps
     * every copy of the list in. The page must render the draft for an editor, as it does on a reload.
     */
    function listWriteAndSwap(list, action, build) {
        return withLock(list.info.key, async () => {
            if (!(await listWrite(list, action, build)).written)
                return false;
            // The new item has no markup yet: a needs-page landing.
            if (may("needs-page", "page"))
                await swapLists(list.info.key);
            return true;
        });
    }
    /** Move, Remove and Undo: the write, then every copy's own markup in the stored order, under the document's lock. */
    function listWriteAndSettle(list, action, build, onWritten, restores) {
        return withLock(list.info.key, async () => {
            const outcome = await listWrite(list, action, build, onWritten);
            if (outcome.written)
                await settleCopies(list.id, list.info.key, outcome.stored, restores);
            return outcome;
        });
    }
    /** Holds the document's lock while `task` runs, and always gives it back. */
    async function withLock(key, task) {
        lock(key);
        try {
            return await task();
        }
        finally {
            unlock(key);
        }
    }
    /**
     * One queue for every swap on the page: a list of one document can hold another's, so an older fetch must never land
     * after a newer one. Calls made while a swap runs share the next run, which fetches once for every document waiting,
     * after the running one has finished, so it sees every write made before the call.
     *
     * Invariants of the swap queue:
     * - Claim and release: each `swapLists` call takes one lock on its document and counts itself in `swapWanted`; the
     *   run that takes it releases exactly that many locks in `finally`, whatever the run does. A call after `destroy()`
     *   takes nothing and queues nothing.
     * - Bound: at most one page request per run, and one run per batch of waiting calls; the request and the load of the
     *   documents it brings in share one `SWAP_TIMEOUT_MS`.
     * - After `destroy()` no page is requested (#68, review round 2): `swapLists` returns at once, and a run already
     *   queued checks before its request, then again after each await, so nothing it fetched lands in host markup.
     * - The table (list-landing.ts): a caller asks its own landing's cell for `page` before it calls `swapLists` (a
     *   catch-up asks caught-up, a move that resolved to nothing asks nothing). The run is then a page landing: it asks
     *   the needs-page row for each effect it carries out (the request, dressing what it brings, `listBusy`, Reload).
     * - `fetchPage` has two callers, this queue and a data-order refresh (`refreshDataOrder`, which only starts while
     *   editing and not destroyed, `refreshReady`, and drops a page fetched across a teardown by `refreshEpoch`).
     */
    let swapChain = Promise.resolve();
    /** Per document, how many calls are waiting for the next run; each holds a lock until that run is over. */
    const swapWanted = new Map();
    function swapLists(key) {
        // The markup is the host's: no page lands in it, and no lock is taken that nothing would ask for.
        if (!may("needs-page", "page"))
            return Promise.resolve();
        lock(key);
        swapWanted.set(key, (swapWanted.get(key) ?? 0) + 1);
        // A swap that failed must not take the ones queued behind it down with it.
        const next = swapChain.then(async () => {
            if (swapWanted.size === 0)
                return;
            const taken = new Map(swapWanted);
            swapWanted.clear();
            try {
                await swapOnce(new Set(taken.keys()));
            }
            catch {
                if (may("needs-page", "toast"))
                    showListReload();
            }
            finally {
                for (const [taker, count] of taken)
                    for (let index = 0; index < count; index += 1)
                        unlock(taker);
            }
        });
        swapChain = next;
        return next;
    }
    function showListReload() {
        toast.show(strings.listReload, "error", [
            { label: strings.reload, onClick: () => location.reload(), variant: "primary" },
        ]);
    }
    /**
     * How long a list swap may take, its page fetch and the load of the documents that page brings in together
     * (`loadArriving`), before the chrome gives up: no page offers Reload; no load dresses those fields locked.
     */
    const SWAP_TIMEOUT_MS = 15000;
    /**
     * The page as it is now, never a cached copy (it would lack the write just made); undefined when it can't be had, or
     * once `signal` aborts.
     */
    async function fetchPage(signal = AbortSignal.timeout(SWAP_TIMEOUT_MS)) {
        try {
            // A page that never answers frees whoever waits on it after 15 s.
            const response = await fetch(location.href, {
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "text/html" },
                signal,
            });
            return response.ok ? new DOMParser().parseFromString(await response.text(), "text/html") : undefined;
        }
        catch {
            return undefined;
        }
    }
    /**
     * What a swap of these documents replaces: the outermost list each of their lists on the page sits in, in page order.
     * A list inside another (of any document) comes with its outermost list.
     */
    function swapTargets(keys) {
        const own = lists
            .filter((list) => keys.has(list.info.key) && list.element.isConnected)
            .map((list) => lists.find((outer) => outer.element === outermostList(list.element)) ?? list);
        return [...new Set(own)].sort(byPageOrder);
    }
    /**
     * Each target matched to its markup on the fetched page: its place among the outermost copies of its list on this
     * page, matched to the same place among the outermost copies there. `missing` when a target has none.
     */
    function matchSwap(page, targets) {
        const fresh = new Map();
        for (const node of page?.querySelectorAll("[data-edit-list]") ?? []) {
            const id = node.getAttribute("data-edit-list") ?? "";
            fresh.set(id, [...(fresh.get(id) ?? []), node]);
        }
        const topLevel = (id) => lists.filter((list) => list.id === id && outermostList(list.element) === list.element).sort(byPageOrder);
        const pairs = [];
        let missing = false;
        for (const list of targets) {
            const index = topLevel(list.id).indexOf(list);
            const node = fresh.get(list.id)?.filter((candidate) => !candidate.parentElement?.closest("[data-edit-list]"))[index];
            if (node)
                pairs.push([list, node]);
            else
                missing = true;
        }
        return { pairs, missing };
    }
    /** Puts the fetched markup in, every place matched before any is replaced, then dresses only what is new. */
    function applySwap(pairs) {
        // A drag the swap ends is put back and writes nothing: the editor hears why (#68, D6).
        const endsDrag = lists.some((list) => list.dragging() && pairs.some(([target]) => target.element.contains(list.element)));
        if (endsDrag && may("needs-page", "announce"))
            toast.announce(strings.listBusy);
        const swapped = [];
        for (const [list, node] of pairs) {
            list.detach?.();
            const imported = document.importNode(node, true);
            list.element.replaceWith(imported);
            swapped.push(imported);
        }
        if (swapped.length > 0)
            rescanWithin(swapped, "needs-page");
        return swapped;
    }
    // Markup that comes back (#98): a page rendered before a write landed (a swap), or an element taken off the page before
    // it (Undo), still shows the value from before.
    // - One rule: whatever puts a value on the page from the session stamps its paths here (a field's save, a panel's
    //   write, a document taken whole: `took`, `repaint`), and whoever brings older markup in shows the fields stamped since
    //   again, from the draft (`showLanded`). A field nothing was written to stays as the host rendered it.
    // - Bound: one number per path written this mount.
    let landings = 0;
    /** Per document, the last landing at each path; the whole document's under `WHOLE`. */
    const landedAt = new Map();
    const WHOLE = "";
    function noteLanded(key, paths = [WHOLE]) {
        landings += 1;
        const known = landedAt.get(key) ?? new Map();
        for (const path of paths)
            known.set(path, landings);
        landedAt.set(key, known);
    }
    /** Shows again the fields inside `within` that a write landed at after `mark` (a reading of `landings`). */
    function showLanded(mark, within) {
        for (const [key, known] of landedAt) {
            const since = [...known].filter(([, landing]) => landing > mark).map(([path]) => path);
            if (since.length === 0)
                continue;
            const show = () => {
                const payload = session.documents.get(key)?.payload;
                if (payload === undefined)
                    return false;
                showWritten(key, since.includes(WHOLE) ? undefined : since, payload, within);
                return true;
            };
            const shown = fields.some((record) => record.info.key === key && within.some((node) => node.contains(record.element)));
            // A refresh that found another editor's version dropped the draft: one read, no retry.
            if (shown && !show() && !destroyed)
                void session.document(key).then(() => !destroyed && show(), () => undefined);
        }
    }
    async function swapOnce(keys) {
        // Queued behind a run that `destroy()` overtook: no page request.
        if (!may("needs-page", "page") || !lists.some((list) => keys.has(list.info.key)))
            return;
        // One budget for the whole swap: the page and the documents it brings in.
        const signal = AbortSignal.timeout(SWAP_TIMEOUT_MS);
        const asked = landings;
        const page = await fetchPage(signal);
        if (!may("needs-page", "page"))
            return;
        await loadArriving(page, signal);
        if (!may("needs-page", "page"))
            return;
        // Read after the fetch: the lists on the page now.
        const { pairs, missing } = matchSwap(page, swapTargets(keys));
        if (missing && may("needs-page", "toast"))
            showListReload();
        showLanded(asked, applySwap(pairs));
    }
    /**
     * The documents a fetched page's lists name that the session hasn't loaded (a card of a project published since), so
     * their fields come in editable rather than locked (#68, checklist item 5). One load per swap, bounded by the swap's
     * own `signal` (`SWAP_TIMEOUT_MS`): on a timeout or a failure the session takes nothing from it, so they come in
     * locked, as before, and the swap goes on and releases its locks (ruled in review round 1, B).
     */
    async function loadArriving(page, signal) {
        const keys = new Set();
        for (const node of page?.querySelectorAll("[data-edit-list], [data-edit-list] [data-edit-field]") ?? []) {
            const address = splitAddress(node.getAttribute("data-edit-list") ?? node.getAttribute("data-edit-field") ?? "");
            if (address && !session.documents.has(address.key))
                keys.add(address.key);
        }
        if (keys.size > 0)
            await session.load([...keys], signal).catch(() => undefined);
    }
    /**
     * After a swap: only the swapped elements are new. Records for elements that left the page go; the new elements'
     * fields and lists are scanned and dressed. Every other field keeps its record, its state and any open widget.
     * `landing` is what brought the new markup: a page (a swap) or a list write's arrangement.
     */
    function rescanWithin(nodes, landing) {
        // After destroy the markup is the host's: nothing is scanned or dressed again (#68, pre-existing).
        if (!may(landing, "dress"))
            return;
        if (active && !active.record.element.isConnected)
            closeActive(false, true);
        for (const record of fields) {
            if (record.element.isConnected)
                continue;
            record.detach?.();
            // Undo may bring the element back: it comes back emptied if it went emptied.
            clearedOf.set(record.element, record.cleared);
        }
        for (const list of lists)
            if (!list.element.isConnected)
                list.detach?.();
        fields = fields.filter((record) => record.element.isConnected);
        lists = lists.filter((list) => list.element.isConnected);
        // Elements still on the page keep their records (a rearranged list keeps most of its fields).
        const added = nodes.flatMap((node) => scanFields(node, (element) => !byElement.has(element)));
        for (const record of added)
            record.cleared = clearedOf.get(record.element);
        const addedLists = nodes.flatMap((node) => scanLists(node));
        lists.push(...addedLists);
        fields.push(...added);
        byElement = new Map(fields.map((record) => [record.element, record]));
        for (const record of added) {
            dressRecord(record);
            // The page renders what is stored. A value still on its way or failed is the editor's, and so is its state, which
            // `dressRecord` showed if it dressed the field.
            const committed = session.committedValue(record.info.key, record.info.path);
            if (committed)
                render(record, committed.value);
        }
        // Swaps take outermost lists, and a rearranged list holds none with chrome, so only the new records need dressing.
        if (editing)
            for (const list of addedLists)
                attachListRecord(list);
        // The swap moved what is around the groups: decide them again (which looks for crossings), or just look.
        if (editing)
            attachGroups();
        else
            outlines.schedule();
        updateBar();
        syncMediaChrome();
        // The badge may have been on a field that left, and a sign too.
        syncBadge();
        queueSigns();
        // The page's fields changed: a sheet row drawn from them redraws.
        readiness.sync();
    }
    /** Whether `node` is inside a list whose document's markup is about to be swapped. */
    function isBusy(node) {
        // Anything in the outermost list a locked list sits in (that is what its swap replaces), and anything holding one.
        return lists.some((list) => locks.has(list.info.key) && (outermostList(list.element).contains(node) || node.contains(list.element)));
    }
    /** The outermost `[data-edit-list]` holding `element` (itself when none does). */
    function outermostList(element) {
        let top = element;
        for (let up = top.parentElement?.closest("[data-edit-list]"); up;) {
            top = up;
            up = up.parentElement?.closest("[data-edit-list]");
        }
        return top;
    }
    const byPageOrder = (a, b) => a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    /** A press inside a list waiting for the page: say so, rather than nothing happening. */
    function refuseBusy(node) {
        if (!isBusy(node))
            return false;
        toast.announce(strings.listBusy);
        return true;
    }
    function itemByKey(list, itemKey) {
        return itemKey === undefined ? undefined : list?.items.find((item) => item.itemKey === itemKey);
    }
    /**
     * Focus an item's toolbar: `preferred` if it is there and not inert, else its first button that isn't, the handle
     * last: Enter and Space do nothing on it.
     */
    function focusTools(item, preferred) {
        // A stacked item has no toolbar: its tools are in the bar's row, whose pressed button keeps focus (B1, B15).
        const tools = item?.element.querySelector(":scope > .cms-item__tools");
        if (!tools)
            return;
        const buttons = [...tools.querySelectorAll("button[data-action]")];
        const enabled = buttons.filter((node) => node.getAttribute("aria-disabled") !== "true");
        const free = (action) => enabled.find((node) => node.dataset.action === action);
        // A move button inert now that the item reached an end: the opposite move, before the handle.
        const opposite = preferred === "up" ? "down" : preferred === "down" ? "up" : undefined;
        const target = free(preferred) ??
            free(opposite) ??
            enabled.find((node) => node.dataset.action !== "grip") ??
            enabled[0] ??
            buttons[0];
        if (!target)
            return;
        for (const node of buttons)
            node.tabIndex = node === target ? 0 : -1;
        // Without hover the toolbar's buttons show only while the item is open: focus its chip instead.
        const chip = tools.querySelector(".cms-item__chip");
        if (chip && getComputedStyle(target).display === "none")
            chip.focus();
        else
            target.focus();
    }
    /**
     * Whether the chrome may move focus after a list operation: the editor hasn't opened another field or a sheet while
     * it ran, and focus isn't somewhere else they chose: it fell to the body with a replaced element, or is in that list.
     */
    function focusIsFree(list) {
        if (active || sheet.isOpen)
            return false;
        const focused = document.activeElement;
        if (focused === null || focused === document.body)
            return true;
        // B14: focus in the bar's row while it shows this list is free for it.
        if (list && stackRow.node.contains(focused) && stackRow.shows() === list.id)
            return true;
        return list?.element.contains(focused) === true;
    }
    /**
     * Opens the new item's first field, or the one the host named, for typing. A field edited in place starts with its
     * text selected, so typing replaces the new item's default rather than adding to it.
     */
    async function openFirstField(list, item) {
        // A new item that isn't the one the editor is on stays unopened: it is hidden, and the write never takes the item (F4).
        // That happens only when the editor chose another chip while the write ran (F4's epoch). Focus stays where they put
        // it: the row is never rebuilt (B1).
        if (list.stack && stackCurrent(list) !== stackId(item))
            return;
        const wanted = options.lists?.[list.id]?.focusField;
        const candidates = fields.filter((record) => item.element.contains(record.element));
        const record = (wanted !== undefined && candidates.find((entry) => entry.info.path === `${item.path}.${wanted}`)) ||
            candidates[0];
        if (!record) {
            focusTools(item);
            return;
        }
        await openField(record);
        if (active?.record !== record || !record.element.isContentEditable)
            return;
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(record.element);
        selection?.removeAllRanges();
        selection?.addRange(range);
    }
    async function addItem(list) {
        if (refuseBusy(list.element))
            return;
        const reason = list.addButton?.dataset.reason;
        if (reason) {
            toast.announce(reason);
            return;
        }
        const make = options.lists?.[list.id]?.newItem;
        if (!make)
            return;
        const copy = copiesOf(list.id).indexOf(list);
        const value = { ...make() };
        // A `_key` the paths can't carry would leave the new item addressed by index: the chrome makes its own instead.
        // A fixed `_key` from newItem would be used twice: the chrome makes a fresh one when it is taken.
        if (!isItemKey(value["_key"]) || list.items.some((item) => item.itemKey === value["_key"])) {
            value["_key"] = newItemKey();
        }
        const itemKey = String(value["_key"]);
        const epoch = stackEpoch(list);
        const ok = await listWriteAndSwap(list, format(strings.listAdd, { noun: list.info.noun }), (items) => ({
            kind: "insert",
            index: items.length,
            value,
        }));
        if (!ok)
            return;
        const fresh = copiesOf(list.id)[copy];
        const item = itemByKey(fresh, itemKey);
        if (!fresh || !item)
            return;
        if (fresh.stack && may("written", "dress")) {
            stackDispatch(fresh, {
                type: "landed",
                kind: "add",
                ids: stackIds(fresh),
                id: itemKey,
                epoch,
                focusFree: focusIsFree(fresh),
            });
        }
        if (may("written", "announce")) {
            toast.announce(format(strings.itemAdded, {
                item: itemName(fresh, item, strings),
                position: fresh.items.indexOf(item) + 1,
                count: fresh.items.length,
            }));
        }
        if (may("written", "focus") && focusIsFree(fresh))
            await openFirstField(fresh, item);
    }
    const dataRefreshes = new Map();
    const refreshing = new Set();
    let refreshEpoch = 0;
    let recheckQueued = false;
    const pressed = new Map();
    /** Entries whose release can no longer reach the page go, and a refresh they held may run. */
    const forgetPresses = (stale) => {
        let gone = false;
        for (const [id, entry] of pressed) {
            if (!stale(entry, id))
                continue;
            pressed.delete(id);
            gone = true;
        }
        if (gone)
            queueRecheck();
    };
    for (const type of ["pointerdown", "pointermove"]) {
        disposer.listen(document, type, (event) => {
            const { pointerId, pointerType, isPrimary, buttons } = event;
            // No button down: whatever this pointer pressed was released where the page didn't hear it.
            if (buttons === 0)
                forgetPresses((_, id) => id === pointerId);
            if (type !== "pointerdown" || buttons === 0 || !event.target)
                return;
            // A first contact of its kind means no other of that kind is down: older entries of that kind are stale.
            if (isPrimary)
                forgetPresses((entry, id) => entry.type === pointerType && id !== pointerId);
            pressed.set(pointerId, { target: event.target, type: pointerType });
        }, { capture: true });
    }
    // A release while the window has no focus, or the page is hidden, may never arrive: no press outlasts either.
    disposer.listen(window, "blur", () => forgetPresses(() => true));
    disposer.listen(document, "visibilitychange", () => {
        if (document.visibilityState === "hidden")
            forgetPresses(() => true);
    });
    for (const type of ["pointerup", "pointercancel"]) {
        disposer.listen(document, type, (event) => {
            pressed.delete(event.pointerId);
            queueRecheck();
        }, { capture: true });
    }
    disposer.listen(document, "focusin", () => queueRecheck(), { capture: true });
    // Between a focusout and its focusin focus sits on body, and the re-check would see rule A pass: a fetch would start
    // on every Tab within the lists, only for the focusin to drop its page. Focus moving into a waiting refresh's lists
    // is left to that focusin.
    disposer.listen(document, "focusout", (event) => {
        const next = event.relatedTarget;
        const intoTargets = next instanceof Node &&
            [...dataRefreshes.keys()].some((key) => swapTargets(new Set([key])).some((list) => list.element.contains(next)));
        if (!intoTargets)
            queueRecheck();
    }, { capture: true });
    function dropRefreshes() {
        dataRefreshes.clear();
        refreshEpoch += 1;
    }
    /**
     * A field saved inside an item of an `order="data"` list can change the host's order, and only the page knows that
     * order: once the save has settled (nothing newer queued, which `saved` state means) a refresh of the document's
     * lists is pending until rule A lets it run.
     */
    function settleDataOrder(slot) {
        if (!editing || destroyed)
            return;
        // Every copy of the field on the page, the one edited first: another copy can sit outside the list, or in another
        // copy of it, earlier on the page.
        const edited = editedIn.get(slot);
        const candidates = recordsFor(slot)
            .map((record) => record.element)
            .filter((node) => node.isConnected)
            .sort((a, b) => (a === edited ? -1 : b === edited ? 1 : 0));
        for (const node of candidates) {
            const list = lists.find((entry) => entry.info.order === "data" &&
                entry.info.key === slot.key &&
                !entry.nested &&
                entry.detach !== undefined &&
                entry.items.some((item) => item.itemKey !== undefined && item.element.contains(node)));
            const item = list?.items.find((entry) => entry.element.contains(node));
            if (!list || !item || item.itemKey === undefined)
                continue;
            dataRefreshes.set(slot.key, { slotId: slot.id, listId: list.id, itemKey: item.itemKey, element: node });
            queueRecheck();
            return;
        }
    }
    /**
     * As `settleDataOrder`, for a panel's write inside an item of an `order="data"` list, whether or not the field is on
     * the page. `payload` names the item when the path counts it by index.
     */
    function settlePanelOrder(key, paths, payload) {
        if (!editing || destroyed)
            return;
        for (const path of paths) {
            for (const list of lists) {
                const { info } = list;
                if (info.order !== "data" || info.key !== key || list.nested || list.detach === undefined)
                    continue;
                const itemPath = itemPathIn(path, info.path);
                const itemKey = itemPath === undefined ? undefined : itemKeyOf(valueAtPath(payload, itemPath));
                if (itemKey === undefined)
                    continue;
                const item = itemByKey(list, itemKey)?.element;
                const slotId = `${key}:${path}`;
                const field = fields.find((record) => record.id === slotId && item?.contains(record.element))?.element;
                dataRefreshes.set(key, { slotId, listId: list.id, itemKey, element: field ?? item ?? list.element });
                queueRecheck();
                return;
            }
        }
    }
    function queueRecheck() {
        if (recheckQueued || dataRefreshes.size === 0)
            return;
        recheckQueued = true;
        queueMicrotask(() => {
            recheckQueued = false;
            for (const key of [...dataRefreshes.keys()])
                void refreshDataOrder(key);
        });
    }
    /** The saved field as the page shows it now: its copy of the list, its item, and its element if it has one. */
    function savedField(refresh) {
        const copies = copiesOf(refresh.listId);
        const holding = refresh.element.isConnected
            ? copies.find((list) => list.element.contains(refresh.element))
            : undefined;
        const list = holding ?? copies.find((copy) => itemByKey(copy, refresh.itemKey) !== undefined);
        const item = itemByKey(list, refresh.itemKey);
        if (!list || !item)
            return undefined;
        const element = holding
            ? refresh.element
            : fields.find((record) => record.id === refresh.slotId && item.element.contains(record.element))?.element;
        return { list, item, element };
    }
    /** Rule A: whether a refresh of `key` may fetch now, or apply what it fetched. */
    function refreshReady(key, targets, refresh) {
        if (!editing || destroyed || refreshing.has(key) || session.isSaving(key) || locks.has(key))
            return false;
        if (targets.length === 0)
            return false;
        const inside = (node) => node instanceof Node && targets.some((list) => list.element.contains(node));
        const open = [active?.record.element, opening?.ticket === openTicket ? opening.record.element : undefined];
        if (open.some(inside) || [...pressed.values()].some((entry) => inside(entry.target)))
            return false;
        const focused = document.activeElement;
        if (focused !== null && focused !== document.body && inside(focused) && focused !== savedField(refresh)?.element)
            return false;
        return !targets.some((list) => isBusy(list.element));
    }
    /** The version of every document with a field or a list inside `targets`, as one comparable string. */
    function versionsWithin(targets) {
        const inside = (node) => targets.some((list) => list.element.contains(node));
        const keys = new Set([
            ...fields.filter((record) => inside(record.element)).map((record) => record.info.key),
            ...lists.filter((list) => inside(list.element)).map((list) => list.info.key),
        ]);
        return JSON.stringify([...keys].sort().map((key) => [key, session.documents.get(key)?.version]));
    }
    async function refreshDataOrder(key) {
        const keys = new Set([key]);
        const started = dataRefreshes.get(key);
        if (!started)
            return;
        const targets = swapTargets(keys);
        if (targets.length === 0) {
            // The document's lists have left the page: nothing is left to sort.
            dataRefreshes.delete(key);
            return;
        }
        if (!refreshReady(key, targets, started))
            return;
        const epoch = refreshEpoch;
        const versions = versionsWithin(targets);
        refreshing.add(key);
        let page;
        const asked = landings;
        try {
            page = await fetchPage();
        }
        finally {
            refreshing.delete(key);
        }
        // Torn down meanwhile: this page is for nobody. A refresh pending since then may now fetch.
        if (epoch !== refreshEpoch) {
            queueRecheck();
            return;
        }
        const wanted = dataRefreshes.get(key);
        if (!wanted)
            return;
        if (wanted !== started) {
            // A newer save settled during the flight: this page may predate it, and that refresh is still to run.
            queueRecheck();
            return;
        }
        if (!page) {
            dataRefreshes.delete(key);
            return;
        }
        const now = swapTargets(keys);
        if (now.length === 0) {
            dataRefreshes.delete(key);
            return;
        }
        if (!refreshReady(key, now, wanted) || versionsWithin(now) !== versions) {
            // Dropped: the refresh stays pending, and runs on the next trigger that finds rule A holding.
            queueRecheck();
            return;
        }
        const { pairs, missing } = matchSwap(page, now);
        // `wanted` is `started` here (checked above, nothing awaited since): only the refresh this page was for goes.
        dataRefreshes.delete(key);
        if (missing)
            return;
        // Where the page shows the item now, just before the swap: one since the save settled may have moved it.
        const shown = savedField(wanted);
        const copy = shown ? copiesOf(wanted.listId).indexOf(shown.list) : -1;
        const before = shown ? shown.list.items.indexOf(shown.item) : -1;
        const hadFocus = shown?.element !== undefined && document.activeElement === shown.element;
        showLanded(asked, applySwap(pairs));
        const fresh = copiesOf(wanted.listId)[copy];
        const moved = itemByKey(fresh, wanted.itemKey);
        if (!fresh || !moved)
            return;
        if (before >= 0 && fresh.items.indexOf(moved) !== before) {
            toast.announce(format(strings.itemSorted, {
                item: itemName(fresh, moved, strings),
                position: fresh.items.indexOf(moved) + 1,
                count: fresh.items.length,
            }));
        }
        if (!hadFocus)
            return;
        fields.find((entry) => entry.id === wanted.slotId && moved.element.contains(entry.element))?.element.focus();
    }
    /**
     * One move write: a step from the stored index (Move up and down, the handle's arrow keys), or next to a neighbour
     * named by `_key` (a drop). Both are resolved against the stored array as the write goes out: the page can show fewer
     * items than are stored, so a page index would name the wrong stored place. A neighbour no longer stored writes
     * nothing. Held until the page shows the move: a swap or another press meanwhile would act on the old order. The
     * announcement and focus are the same for every route. Resolves with what the write came to.
     */
    async function moveItem(list, item, place, label, focusOn, 
    /** Runs right after the write, before the copies are arranged: a drop puts its element back here. */
    onWritten) {
        const name = itemName(list, item, strings);
        const copy = copiesOf(list.id).indexOf(list);
        const outcome = await listWriteAndSettle(list, label, (items) => {
            const from = storedIndex(items, item);
            let to;
            if (typeof place === "number") {
                to = from + place;
            }
            else {
                const after = "after" in place;
                const at = items.findIndex((entry) => itemKeyOf(entry) === (after ? place.after : place.before));
                // `move` takes the index the item ends at, counted once it is out of the array.
                const shifted = at > from ? at - 1 : at;
                to = at < 0 ? -1 : after ? shifted + 1 : shifted;
            }
            return from < 0 || to < 0 || to >= items.length || to === from ? undefined : { kind: "move", from, to };
        }, onWritten);
        if (!outcome.written)
            return outcome.landing;
        // After `destroy()` the write only arranged the page: no announcement, no focus (list-landing.ts).
        const fresh = copiesOf(list.id)[copy];
        const moved = itemByKey(fresh, item.itemKey);
        if (!fresh || !moved)
            return "written";
        if (may("written", "announce")) {
            toast.announce(format(strings.itemMoved, { item: name, position: fresh.items.indexOf(moved) + 1, count: fresh.items.length }));
        }
        if (may("written", "focus") && focusIsFree(fresh))
            focusTools(moved, focusOn);
        return "written";
    }
    /**
     * A drop, named in messages as Move up or Move down by where it went on the page. One that wrote nothing puts the
     * element back; when the markup it came from has gone, the list is arranged in the stored order instead (once, from
     * what the session holds, or from the page when its markup can't show that). Not while the document is locked: what
     * holds the lock arranges or swaps every copy when it is done.
     */
    async function dropItem(list, item, place, putBack) {
        const order = list.orderable ?? list.items;
        const from = order.indexOf(item);
        const up = "before" in place || order.findIndex((other) => itemId(list.info, other) === place.after) < from;
        const placement = { item: itemName(list, item, strings), position: from + 1, count: order.length };
        const label = format(up ? strings.itemMoveUp : strings.itemMoveDown, placement);
        // Put back before the copies are arranged, so a drop leaves the markup a move does. Not after `destroy()`: a copy
        // that can't be arranged then keeps the order the editor dropped, never the one before it (review round 1, C).
        const beforeArrange = () => {
            if (may("written", "put-back"))
                putBack();
        };
        const landing = list.info.keyBy === "value"
            ? await valueMove(list, item, place, label, "grip", beforeArrange)
            : await moveItem(list, item, place, label, "grip", beforeArrange);
        if (landing === "written")
            return true;
        // Nothing written (it resolved to nothing, or was refused): each step asks that landing's cell. Back where it was
        // (after `destroy()` too, a content write); else arranged, or the page asked, only while mounted.
        if (may(landing, "put-back") && putBack())
            return false;
        if (!may(landing, "arrange") || locks.has(list.info.key))
            return false;
        // By element: a re-dress since the drag may have made a newer record for the same list.
        const current = lists.find((entry) => entry.element === list.element);
        if (!current?.element.isConnected)
            return false;
        const stored = valueAtPath(session.documents.get(list.info.key)?.payload, list.info.path);
        const arranged = Array.isArray(stored) && arrangeList(current, stored, landing);
        if (!arranged && may(landing, "page"))
            void swapLists(list.info.key);
        return false;
    }
    /** Move up or Move down in a value list: the only actions it has. */
    async function moveValue(list, item, action, pressed, focusOn) {
        if (action !== "up" && action !== "down")
            return;
        const reason = pressed.dataset.reason;
        if (pressed.getAttribute("aria-disabled") === "true") {
            if (reason)
                toast.announce(reason);
            return;
        }
        if (refuseBusy(list.element))
            return;
        await valueMove(list, item, action, pressed.getAttribute("aria-label") ?? action, focusOn ?? action);
    }
    /**
     * One move in a value list (#68, contract D3 and D6; the rule and its invariants are in value-move.ts). The press
     * names the moved value and, by value, its neighbour among the items this copy orders now; `resolveValueMove` turns
     * that into one `move` on the stored array when the write goes out, on the list write chain with `expectedVersion`,
     * under the document's lock. Written: every copy is arranged. A move that resolves to nothing because the stored
     * order changed writes nothing, says so (`itemMoveGone`) and catches the page up, still under the lock. No array or
     * a non-string entry: nothing written, one warning. A conflict is the chain's (`actionConflict` and a catch-up).
     * Resolves with what the write came to.
     */
    async function valueMove(list, item, place, label, focusOn, 
    /** Runs right after the write, before the copies are arranged: a drop puts its element back here. */
    onWritten) {
        const moved = item.value;
        if (!moved)
            return "nothing";
        const { key } = list.info;
        const orderable = (list.orderable ?? []).flatMap((entry) => (entry.value ? [entry.value] : []));
        const name = itemName(list, item, strings);
        const copy = copiesOf(list.id).indexOf(list);
        const result = {};
        const outcome = await withLock(key, async () => {
            const done = await listWrite(list, label, (_items, stored) => {
                const move = resolveValueMove(stored, orderable, moved, place);
                if ("nothing" in move) {
                    result.nothing = move.nothing;
                    return undefined;
                }
                return { kind: "move", from: move.from, to: move.to };
            }, onWritten);
            if (done.written)
                await settleCopies(list.id, key, done.stored);
            else if (result.nothing === "moved-gone" ||
                result.nothing === "neighbour-gone" ||
                result.nothing === "in-place") {
                if (may("nothing", "announce"))
                    toast.announce(format(strings.itemMoveGone, { item: name }));
                if (may("nothing", "page"))
                    await swapLists(key);
            }
            return done;
        });
        const landed = outcome.written ? "written" : outcome.landing;
        if (may(landed, "warn") && (result.nothing === "no-array" || result.nothing === "not-strings")) {
            warnList(list, result.nothing, result.nothing === "no-array"
                ? `${list.id} holds no array, so its items can't move. See docs/chrome.md → Lists → Value lists.`
                : `${list.id} has a stored entry that isn't a string, so nothing moved. A value list holds strings only. See docs/chrome.md → Lists → Value lists.`);
        }
        const fresh = copiesOf(list.id)[copy];
        const shown = fresh?.items.find((entry) => entry.value === moved);
        if (!fresh || !shown)
            return landed;
        if (landed === "written" && may(landed, "announce")) {
            const ordered = fresh.orderable ?? fresh.items;
            toast.announce(format(strings.itemMoved, { item: name, position: ordered.indexOf(shown) + 1, count: ordered.length }));
        }
        if (may(landed, "focus") && focusIsFree(fresh))
            focusTools(shown, focusOn);
        return landed;
    }
    async function actOnItem(list, item, action, pressed, 
    /** The button focus returns to after a move, when it isn't `action`'s: the drag handle, for an arrow key. */
    focusOn) {
        const reason = pressed.dataset.reason;
        if (pressed.getAttribute("aria-disabled") === "true") {
            if (reason)
                toast.announce(reason);
            return;
        }
        if (refuseBusy(list.element))
            return;
        await runItemAction(list, item, action, pressed, focusOn);
    }
    /** What `actOnItem` does once the press passed its checks. */
    async function runItemAction(list, item, action, pressed, focusOn) {
        const name = itemName(list, item, strings);
        const label = pressed.getAttribute("aria-label") ?? action;
        const copy = copiesOf(list.id).indexOf(list);
        if (action === "up" || action === "down") {
            await moveItem(list, item, action === "up" ? -1 : 1, label, focusOn ?? action);
            return;
        }
        if (action === "duplicate") {
            const itemKey = newItemKey();
            const epoch = stackEpoch(list);
            const ok = await listWriteAndSwap(list, label, (items) => {
                const from = storedIndex(items, item);
                const original = items[from];
                if (from < 0 || typeof original !== "object" || original === null || Array.isArray(original))
                    return undefined;
                return { kind: "insert", index: from + 1, value: { ...original, _key: itemKey } };
            });
            if (!ok)
                return;
            const fresh = copiesOf(list.id)[copy];
            const duplicate = itemByKey(fresh, itemKey);
            if (!fresh || !duplicate)
                return;
            if (fresh.stack && may("written", "dress")) {
                stackDispatch(fresh, {
                    type: "landed",
                    kind: "duplicate",
                    ids: stackIds(fresh),
                    id: itemKey,
                    epoch,
                    focusFree: focusIsFree(fresh),
                });
            }
            if (may("written", "announce")) {
                toast.announce(format(strings.itemDuplicated, {
                    item: name,
                    position: fresh.items.indexOf(duplicate) + 1,
                    count: fresh.items.length,
                }));
            }
            if (may("written", "focus") && focusIsFree(fresh))
                await openFirstField(fresh, duplicate);
            return;
        }
        const position = list.items.indexOf(item);
        let removed;
        // In every copy, where Undo puts the item back: before the next markup that is the host's (the chrome's own rows
        // come and go).
        const places = new Map();
        for (const each of copiesOf(list.id)) {
            const element = itemByKey(each, item.itemKey)?.element;
            if (!element?.parentNode || item.itemKey === undefined)
                continue;
            let next = element.nextSibling;
            while (next instanceof Element && next.classList.contains("cms-root"))
                next = next.nextSibling;
            places.set(each.element, { key: item.itemKey, element, parent: element.parentNode, next, mark: landings });
        }
        let dropped = [];
        const outcome = await listWriteAndSettle(list, label, (items) => {
            const index = storedIndex(items, item);
            if (index < 0)
                return undefined;
            // Its neighbours, so Undo puts it back between them even after other changes in this session.
            removed = {
                value: items[index],
                index,
                before: itemKeyOf(items[index - 1]),
                after: itemKeyOf(items[index + 1]),
            };
            return { kind: "remove", index };
        }, () => {
            // On the chain, before a save queued behind the remove starts: a value inside the removed item (or on the item
            // itself) has nowhere left to go. It is dropped, and the toast says so.
            const inItem = (path) => path === item.path || path.startsWith(`${item.path}.`);
            dropped = session.dropSaves(list.info.key, inItem);
            // An upload for a field of the item has nowhere to go either: it stops (or its ready value goes), and counts
            // as a dropped change.
            const stopped = namedBy(lifecycleStep({ type: "itemRemoved", key: list.info.key, itemPath: item.path }).effects);
            dropped.push(...stopped.map((entry) => entry.path));
        });
        if (!outcome.written || !removed)
            return;
        // After `destroy()` the write only took the item off the page: no Undo window, toast, words or focus.
        if (may("written", "timer")) {
            const entry = {
                listId: list.id,
                key: list.info.key,
                path: list.info.path,
                name,
                places,
                timer: undefined,
                toast: undefined,
                ...removed,
            };
            removals.push(entry);
            // Each removal has its own 15 seconds: nothing pauses or extends another's (ruled 2026-11-18).
            entry.timer = setTimeout(() => expireRemoval(entry), UNDO_MS);
            entry.droppedChange = dropped.length > 0;
            if (may("written", "toast"))
                showRemovalToast(entry);
        }
        const fresh = copiesOf(list.id)[copy];
        if (fresh?.stack && may("written", "dress")) {
            stackDispatch(fresh, { type: "removed", ids: stackIds(fresh), id: stackId(item) });
        }
        if (may("written", "announce"))
            toast.announce(format(fresh?.stack ? strings.itemRemovedStack : strings.itemRemoved, {
                item: name,
                count: fresh?.items.length ?? 0,
                shortcut: shortcutFor(strings, "undo"),
            }));
        const next = fresh?.items[position] ?? fresh?.items[position - 1];
        // A stacked list's Remove is in the bar's row: it keeps focus, or B15 moves it when the row takes it away.
        if (fresh?.stack || !may("written", "focus") || !focusIsFree(fresh))
            return;
        if (next)
            focusTools(next);
        // No item left, and maybe no Add: focus goes to the list's Undo, so the keyboard user stays in the list.
        else
            (fresh?.addButton ?? fresh?.undoButton)?.focus();
    }
    const UNDO_MS = 15000;
    function showRemovalToast(entry) {
        const message = format(entry.droppedChange ? strings.removedDroppedToast : strings.removedToast, {
            item: entry.name,
        });
        entry.toast = toast.show(message, "info", [
            { label: strings.undo, onClick: () => void undoRemoval(undefined, entry), variant: "primary" },
        ]);
        syncUndoButtons();
    }
    /** A removal's window is over: its button, its toast and Ctrl/⌘+Z for it go. */
    function expireRemoval(entry) {
        entry.expired = true;
        const at = removals.indexOf(entry);
        if (at >= 0)
            removals.splice(at, 1);
        const showing = entry.toast !== undefined && toast.isShowing(entry.toast);
        if (entry.toast !== undefined)
            toast.hideIf(entry.toast);
        // An older removal still in its window gets its toast back.
        const previous = removals.at(-1);
        if (showing && previous)
            showRemovalToast(previous);
        else
            syncUndoButtons();
    }
    /** Each copy of a list shows Undo while one of the list's removals can still be undone. */
    function syncUndoButtons() {
        for (const list of lists) {
            if (!list.undoButton)
                continue;
            const hidden = !removals.some((removal) => removal.listId === list.id);
            if (list.undoButton.hidden === hidden)
                continue;
            list.undoButton.hidden = hidden;
        }
    }
    /**
     * Undoes `entry`, else the newest removal from `listId`, else the newest of all. The removal's own window keeps
     * running; another removal's is untouched.
     */
    async function undoRemoval(listId, entry, pressedIn) {
        const last = entry ?? (listId === undefined ? removals.at(-1) : removals.findLast((removal) => removal.listId === listId));
        if (!last || !removals.includes(last))
            return;
        // The copy the editor pressed in: focus and the announcement stay there. Pressed in a plain copy (not the stack),
        // they stay there even when the stack takes the landing (round 3 finding 1).
        const copies = copiesOf(last.listId);
        const copy = pressedIn && copies.includes(pressedIn) ? copies.indexOf(pressedIn) : 0;
        const fromPlain = pressedIn !== undefined && copies.includes(pressedIn) && pressedIn.stack === undefined;
        const list = copies[copy];
        const itemKey = itemKeyOf(last.value);
        if (!list || itemKey === undefined) {
            // Its list has left the page (or it can't be matched): it can't come back here, and mustn't block older ones.
            clearTimeout(last.timer);
            expireRemoval(last);
            return;
        }
        if (refuseBusy(list.element))
            return;
        const at = removals.indexOf(last);
        const epoch = stackEpoch(list);
        removals.splice(at, 1);
        if (last.toast !== undefined)
            toast.hideIf(last.toast);
        syncUndoButtons();
        const outcome = await listWriteAndSettle(list, strings.undo, (items) => {
            const before = last.before === undefined ? -1 : items.findIndex((entry) => itemKeyOf(entry) === last.before);
            const after = last.after === undefined ? -1 : items.findIndex((entry) => itemKeyOf(entry) === last.after);
            const index = before >= 0 ? before + 1 : after >= 0 ? after : Math.min(last.index, items.length);
            return { kind: "insert", index, value: last.value };
        }, undefined, last.places);
        if (!outcome.written) {
            // After `destroy()`: no toast, and no Undo window offered again (list-landing.ts).
            if (!may(outcome.landing, "toast"))
                return;
            if (outcome.conflict) {
                // Another editor changed the list: putting the item back at its old place would land in their content.
                clearTimeout(last.timer);
                toast.show(format(strings.undoConflict, { key: last.key, item: last.name }), "error");
                return;
            }
            // Nothing written (offline, a refusal): the removal can still be undone, within its own window and in its place.
            if (last.expired)
                return;
            removals.splice(Math.min(at, removals.length), 0, last);
            showRemovalToast(last);
            return;
        }
        clearTimeout(last.timer);
        // After `destroy()` the write only put the item back on the page: no announcement, toast or focus.
        // E1: the landing goes to the dressed stack (D9: one copy), whichever copy the undo was pressed in or resolved:
        // a plain copy earlier in markup has no stack to take it. Round 2 finding 6: when the stack takes it and the undo
        // didn't come from a plain copy (the notice, or the stack itself through the row), the announcement and focus
        // follow the stack's restored item too. Round 3 finding 1: pressed in a plain copy, they stay in that copy.
        const stack = liveStack(last.listId);
        const stacked = itemByKey(stack, itemKey);
        if (stack && stacked && may("written", "dress")) {
            stackDispatch(stack, {
                type: "landed",
                kind: "undo",
                ids: stackIds(stack),
                id: itemKey,
                epoch,
                focusFree: focusIsFree(stack),
            });
        }
        const toStack = stack !== undefined && stacked !== undefined && !fromPlain;
        const fresh = toStack ? stack : copiesOf(last.listId)[copy];
        const restored = toStack ? stacked : itemByKey(fresh, itemKey);
        if (fresh && restored) {
            if (may("written", "announce")) {
                toast.announce(format(strings.itemRestored, {
                    item: last.name,
                    position: fresh.items.indexOf(restored) + 1,
                    count: fresh.items.length,
                }));
            }
            if (may("written", "focus") && focusIsFree(fresh))
                focusTools(restored);
        }
        const previous = removals.at(-1);
        if (previous && may("written", "toast"))
            showRemovalToast(previous);
    }
    /** Content replaced by a lifecycle write: the removals Undo would put back no longer apply to it. */
    function forgetRemovals(key) {
        for (const removal of [...removals]) {
            if (removal.key !== key)
                continue;
            clearTimeout(removal.timer);
            if (removal.toast !== undefined)
                toast.hideIf(removal.toast);
            removals.splice(removals.indexOf(removal), 1);
        }
        syncUndoButtons();
    }
    function fieldFrom(event) {
        if (!editing || !(event.target instanceof Element))
            return undefined;
        if (event.target.closest(".cms-root"))
            return undefined;
        const target = event.target.closest("[data-edit-field]");
        return target ? byElement.get(target) : undefined;
    }
    // Delegated listeners on the scanned root, so fields added by `refresh()` need nothing new.
    disposer.listen(scanRoot, "click", (event) => {
        const record = fieldFrom(event);
        if (!record)
            return;
        // Fields often sit inside links and cards; while editing, a click edits rather than navigates.
        event.preventDefault();
        if (active?.record !== record)
            void openField(record);
    }, { capture: true });
    disposer.listen(scanRoot, "keydown", (event) => {
        const record = fieldFrom(event);
        if (!record || event.defaultPrevented || event.target !== record.element || active?.record === record)
            return;
        const key = event.key;
        // Space opens a media field too: it has no text for Space to type into.
        if (key !== "Enter" && !(key === " " && isMedia(record)))
            return;
        event.preventDefault();
        void openField(record);
    });
    /** Ctrl/⌘+Z in a list, or in the bar's row (D8: the list it shows), undoes that list's newest removal. */
    const undoShortcut = (event) => {
        const key = event;
        if (!editing || key.defaultPrevented || key.key.toLowerCase() !== "z" || !(key.ctrlKey || key.metaKey))
            return;
        if (key.shiftKey || key.altKey || removals.length === 0 || !(event.target instanceof Element))
            return;
        const target = event.target;
        if (target.closest("input, textarea, select, [contenteditable]"))
            return;
        const shown = stackRow.node.contains(target) ? stackRow.shows() : undefined;
        const inList = target.closest(".cms-list");
        const list = shown === undefined ? lists.find((entry) => inList !== null && entry.element === inList) : liveStack(shown);
        if (!list || !removals.some((removal) => removal.listId === list.id))
            return;
        event.preventDefault();
        void undoRemoval(list.id, undefined, list);
    };
    // The chrome's root sits in the page's body, outside an `options.root` host: the row's keys reach it there. With the
    // body as the root they reach both, and the first to undo prevents the default for the other.
    disposer.listen(scanRoot, "keydown", undoShortcut);
    disposer.listen(chrome, "keydown", undoShortcut);
    // What the badge follows (`follow`), then the badge itself. The last of hover and focus to reach an unmarked field
    // shows its label.
    disposer.listen(scanRoot, "mouseover", (event) => {
        notePointer(event);
        const record = fieldFrom(event);
        if (!record)
            return;
        follow.hovered = record.element;
        follow.hoverLabel = true;
        syncBadge();
    });
    disposer.listen(document, "mousemove", notePointer, { capture: true, passive: true });
    disposer.listen(scanRoot, "focusin", (event) => {
        const record = fieldFrom(event);
        if (!record)
            return;
        follow.focused = record.element;
        follow.focusLabel = true;
        if (marksOn(record).length === 0)
            follow.hoverLabel = false;
        syncBadge();
    });
    // A media render writes right after its cms:change (unless prevented): the description follows it once it has.
    disposer.listen(scanRoot, "cms:change", (event) => {
        const record = event.target instanceof HTMLElement ? byElement.get(event.target) : undefined;
        if (record && isMedia(record))
            queueMicrotask(() => describe(record));
        // Any field's render may move the page under a veil, a sign or a message without a scroll or a resize (the frame
        // runs after the write).
        veils?.remeasure();
        signs.remeasure();
    });
    disposer.listen(scanRoot, "mouseout", () => {
        follow.hovered = undefined;
        dropLabels();
        syncBadge();
    });
    disposer.listen(scanRoot, "focusout", () => {
        follow.focused = undefined;
        dropLabels();
        syncBadge();
    });
    disposer.listen(document, "keydown", (event) => {
        if (event.key === "Escape" && sheet.isOpen)
            sheet.close();
    });
    // In the capture phase, so a scroll in any container of the page is heard. The chrome's own surfaces move no field.
    disposer.listen(window, "scroll", (event) => {
        if (event.target instanceof Node && chrome.contains(event.target))
            return;
        dropLabels();
        syncBadge();
    }, { capture: true, passive: true });
    disposer.listen(window, "resize", () => syncBadge(), { passive: true });
    /** Every sheet goes through here: it cancels a slow popover, and an open edit lands before the sheet reads anything. */
    function openSheet(title, build, opener) {
        openTicket += 1;
        closeActive(false, true);
        lifecycleStep({ type: "settleLeaving", known: tasks.known() });
        sheet.open(title, build, opener);
    }
    /** The page's media fields of `key`, one per slot (only with the default media widget). */
    function mediaFieldsOf(key) {
        const seen = new Set();
        return fields.filter((record) => {
            if (!isMedia(record) || record.info.key !== key || seen.has(record.id))
                return false;
            seen.add(record.id);
            return true;
        });
    }
    /** `lines` null is a first publish. Fetched afresh each time, so another editor's change shows. */
    async function changesOf(key) {
        const { document, published } = await session.documentForPublish(key);
        updateBar();
        // `documentForPublish` rejects an unreadable one, so what is not `ok` here is nothing published.
        if (published.state !== "ok")
            return { lines: null, payload: document.payload };
        const publishedPayload = published.payload;
        const entries = diffPayloads(publishedPayload, document.payload);
        const media = mediaFieldsOf(key).map((record) => record.info.path);
        if (!renderer || media.length === 0)
            return { lines: entries.map((entry) => ({ entry })), payload: document.payload };
        const folded = foldMediaDiff(entries, media, publishedPayload, document.payload);
        // foldMediaDiff hands back the entries it didn't fold as they were: a new entry is a media field's.
        const isFolded = (entry) => !entries.includes(entry);
        const ids = [...new Set(folded.filter(isFolded).flatMap(mediaDiffIds))];
        // A publisher without edit access may get a 403 here: the names fall back to ids.
        const renders = ids.length === 0 ? new Map() : await renderer.resolve(key, ids).catch(() => new Map());
        const nameOf = (id) => renders.get(id)?.filename;
        return {
            lines: folded.map((entry) => isFolded(entry) ? { entry, text: describeMediaChange(entry, nameOf, strings) } : { entry }),
            payload: document.payload,
        };
    }
    function changeLine({ entry, text }) {
        const detail = text ??
            (entry.kind === "added"
                ? format(strings.diffAdded, { value: short(entry.after) })
                : entry.kind === "removed"
                    ? format(strings.diffRemoved, { value: short(entry.before) })
                    : format(strings.diffChanged, { before: short(entry.before), after: short(entry.after) }));
        return element("li", { "data-path": entry.path, "data-kind": entry.kind }, [
            element("code", {}, [entry.path === "" ? strings.diffRoot : entry.path]),
            " ",
            detail,
        ]);
    }
    /** The notes for this page's media fields of `key` with no alt text in `payload`: warnings, not blockers. */
    function noAltNotes(key, payload) {
        return mediaFieldsOf(key).flatMap((record) => {
            const read = readMediaValue(valueAtPath(payload, record.info.path));
            if (read.status !== "media" || isVideoField(record.element) || !isAltMissing(read.media))
                return [];
            const label = record.info.label ?? record.info.path;
            return [element("p", { class: "cms-muted" }, [format(strings.mediaPublishNoAlt, { label })])];
        });
    }
    /** Never rejects: a failure is shown in `target`. Once `isCurrent` is false, the result is dropped. */
    async function fillChanges(key, target, isCurrent) {
        const note = (text, className = "cms-muted") => target.replaceChildren(element("p", { class: className }, [text]));
        note(strings.loadingChanges);
        try {
            const { lines, payload } = await changesOf(key);
            if (!isCurrent())
                return;
            if (lines === null)
                note(strings.firstPublish);
            else if (lines.length === 0)
                note(strings.noDifferences);
            else
                target.replaceChildren(element("ul", { class: "cms-list" }, lines.map(changeLine)));
            target.append(...noAltNotes(key, payload));
        }
        catch (error) {
            if (isCurrent())
                note(format(strings.changesFailed, { message: errorMessage(error, strings) }), "cms-error");
        }
    }
    /** The issues of a publish refusal (422 `rule: "publish"`), or none when the body isn't that shape. */
    function issuesOfRefusal(error) {
        if (!(error instanceof ContentRequestError) || error.rule !== "publish" || !Array.isArray(error.issues))
            return [];
        return error.issues.flatMap((entry) => {
            const issue = entry;
            if (!Array.isArray(issue.path) || typeof issue.message !== "string")
                return [];
            // The server names the field as the page writes it (review round 4); without it the path is matched instead.
            const field = typeof issue.field === "string" ? { field: issue.field } : {};
            return [{ path: issue.path, ...field, message: issue.message }];
        });
    }
    /**
     * Bulk publish and discard act on touched documents the user may publish, listed before anything happens. `only`
     * lists these documents instead, touched or not: the one whose publish conflicted, or every document a run held back
     * as not ready (Show what's missing).
     *
     * Invariants of the sheet (review round 2 of #101, feat(chrome): publish readiness on the Publish sheet):
     * - ROWS. A row leaves by `drop` only: through `recheckRows` (access lost, its document gone, or a save that never
     *   changed it) or a run's own success. `drop` ends the row's check (`accessLost`), so a row not in the sheet owns no
     *   ticket (review round 6). While `running`, from Confirm's press to `resume` or the sheet's close, `recheckRows`
     *   runs only before the run's plan is made; once made, no row leaves except by being sent, so every planned key is either
     *   done (its row gone) or not done (its row still there). A key whose publisher access went during the run is not
     *   sent and counts as not done; `resume` then takes its row off.
     * - EMPTY. When the last row leaves, the body says there is nothing to do and Confirm leaves with the rows (disabled,
     *   and `syncConfirm` keeps it disabled with no rows): an empty sheet never has an enabled Confirm.
     * - CHECKS (publish). The sheet owns the readiness requests: `sheetOpened` at open, `sheetClosed` at teardown, and a
     *   dropped row ends its check (`accessLost`, sent by `drop`). It may be open outside editing (a review after a host
     *   `api.publish` conflict): then each issue shows its message only, and the held toast offers Show what's missing only while
     *   editing (Done hides it), because Go to field exists only while editing.
     * - FOCUS (review round 4). Focus never drops to the body while the sheet is open: when Confirm turns disabled while
     *   it has focus (`syncConfirm`), when a run hands focus back with Confirm disabled (`resume`), or when a node that
     *   had focus leaves (a row dropped, a row's check redrawn, the last row gone), focus moves to the first Go to field
     *   in the sheet, else to the sheet (its first button), through `rescueFocus` only. A redrawn check first keeps
     *   focus on the item it was on, then the row's first button.
     * - HELD TOAST (review round 4). Every run that held documents back names them once in its closing toast: the held
     *   toast when everything sent went, else `readinessHeldAlso` after the partial or stopped sentence, whose counts
     *   stay over the sent documents. Either offers Show what's missing (every held document) only while editing, and
     *   either is the `heldToastToken` toast that Done hides.
     * - PRESS (review round 6). From a primary `pointerdown` on the actions (button 0: a mouse, or the primary touch or
     *   pen contact; review round 7) to its end, nothing swaps Confirm's text or moves it: the blur's date line, and the
     *   readiness subscriber's `syncRows` (a row dropped, a check redrawn, with their focus handling) and `syncConfirm`,
     *   wait in `afterPress` and run once after the click, if the sheet is still open. A press ends on `pointerup`,
     *   `pointercancel`, `contextmenu`, `lostpointercapture` or the window's own blur (`PRESS_ENDS`), so it can't stay
     *   stuck when its release never comes. Teardown drops the callbacks, the listeners and the press.
     * Bounds: one `settling` wait per document; one readiness subscription per sheet, ended at teardown; at most three
     * callbacks waiting on a press.
     */
    function openBulk(kind, opener, only, quiet = false) {
        const title = kind === "publish" ? strings.publishTitle : strings.discardTitle;
        openSheet(title, (body) => {
            // Built here, not before `openSheet`: it commits the open edit first, and that save must be listed.
            const touched = only === undefined
                ? bulkDocuments()
                : [...new Set(only)].flatMap((key) => {
                    const state = session.documents.get(key);
                    return state ? [state] : [];
                });
            const eligible = touched.filter((state) => (kind === "publish" ? state.access.publish : state.access.edit));
            let isOpen = true;
            const nothing = () => element("p", {}, [kind === "publish" ? strings.nothingToPublish : strings.nothingToDiscard]);
            /**
             * Publish: uploads in progress and ready values not saved are not changes, and the sheet says so
             * (mediaPublishPending, mediaReadyNotPublished), under the row of their document, or apart when it has none
             * (also in the "Nothing to publish" state). Re-drawn on every task change while the sheet is open; nothing
             * saves behind it (rule 6).
             */
            const uploadsApart = element("div", { class: "cms-diff", hidden: true });
            const uploadRows = new Map();
            /** Discard: what a success does to each of a row's uploads, by phase (finding 8). */
            const discardNote = (entry) => entry.ready
                ? strings.mediaDiscardDropsReady
                : tasks.phase(entry) === "failed"
                    ? strings.mediaDiscardDropsFailed
                    : strings.mediaDiscardStops;
            const syncUploads = () => {
                const byKey = new Map();
                for (const entry of kind === "publish" ? tasks.pending() : tasks.all()) {
                    const note = kind === "discard"
                        ? discardNote(entry)
                        : entry.ready
                            ? strings.mediaReadyNotPublished
                            : strings.mediaPublishPending;
                    const line = element("p", { class: "cms-muted" }, [format(note, { label: entry.label })]);
                    byKey.set(entry.key, [...(byKey.get(entry.key) ?? []), line]);
                }
                const apart = [];
                // Discard touches only its rows' documents: an upload elsewhere isn't its to name.
                for (const [key, lines] of byKey) {
                    if (!uploadRows.has(key) && kind === "publish")
                        apart.push(...lines);
                }
                for (const [key, holder] of uploadRows)
                    holder.replaceChildren(...(byKey.get(key) ?? []));
                uploadsApart.replaceChildren(...apart);
                uploadsApart.hidden = apart.length === 0;
            };
            /** Behind a Publish sheet no ready toast is offered (rule 6): one showing goes, and is told again after. */
            const watchUploads = () => {
                uploadNotes = syncUploads;
                if (kind !== "publish")
                    return;
                lifecycleStep({
                    type: "publishOpened",
                    readyToastShowing: readyToastToken !== undefined && toast.isShowing(readyToastToken),
                });
            };
            const unwatchUploads = () => {
                if (uploadNotes === syncUploads)
                    uploadNotes = undefined;
                if (kind !== "publish")
                    return;
                lifecycleStep({ type: "publishClosed" });
                queueMicrotask(offerPending);
            };
            if (eligible.length === 0) {
                body.append(nothing(), uploadsApart);
                syncUploads();
                watchUploads();
                return unwatchUploads;
            }
            // A run is going: Confirm stays off whatever else tries to enable it. Only the sheet closing ends it early.
            let running = false;
            // The document a run has handed to `publish` or `discard`: it keeps its review if the sheet closes.
            let inFlight;
            const rows = new Map();
            const leftOut = [];
            const leftOutNote = element("p", { class: "cms-muted", hidden: true });
            /** Publish only: the rows the readiness check holds back, and the line that says so. */
            const heldNote = element("p", { class: "cms-muted", hidden: true });
            const othersNote = element("p", { class: "cms-muted", hidden: true });
            const otherKeys = touched.filter((state) => !eligible.includes(state)).map((state) => state.key);
            const syncOthers = () => {
                const count = otherKeys.filter((key) => session.documents.get(key)?.touched === true || session.isSaving(key)).length;
                const template = kind === "publish" ? strings.othersNeedPublisher : strings.othersNeedEditor;
                othersNote.hidden = count === 0;
                othersNote.textContent = count === 0 ? "" : format(template, { count });
            };
            /**
             * Resolves once none of the document's writes is queued or on the wire, however many arrive meanwhile. One wait
             * per document at a time, shared by the sheet and Confirm, so each settling rechecks the rows once.
             */
            const settling = new Map();
            const writesSettled = (key) => {
                const waiting = settling.get(key);
                if (waiting)
                    return waiting;
                const wait = (async () => {
                    do {
                        await session.pending(key);
                    } while (session.isSaving(key));
                })().finally(() => settling.delete(key));
                settling.set(key, wait);
                return wait;
            };
            /**
             * Focus that can't stay where it is (a disabled Confirm, a node taken out): the first Go to field in the sheet,
             * else the sheet itself, as its first button (review round 4). Never the body.
             */
            const rescueFocus = () => {
                const goTo = body.querySelector(".cms-readiness__item button");
                (goTo ?? sheet.node.querySelector("button"))?.focus();
            };
            /**
             * Takes a row off the sheet: its node, its diff read and review, its upload lines, and its readiness check. A row
             * not in the sheet owns no ticket (review round 6): whatever took it off (a run's success, a save that never
             * changed it, access lost, its document deleted or gone from the summaries), `accessLost` ends its request, so
             * none goes out or lands for it and nothing is announced. Sent last: it notifies the sheet, which finds the row
             * gone already. Sending it for a row whose check already ended changes nothing.
             */
            const drop = (key, row) => {
                const hadFocus = row.item.contains(document.activeElement);
                row.item.remove();
                row.ticket += 1;
                if (row.review)
                    session.endReview(key, row.review);
                rows.delete(key);
                uploadRows.delete(key);
                if (hadFocus)
                    rescueFocus();
                if (kind === "publish")
                    readiness.dispatch({ type: "accessLost", key });
            };
            /** Publish: a row whose publisher access went (a 403, a refresh) can't be published from here. */
            const accessGone = (key) => kind === "publish" && session.documents.get(key)?.access.publish !== true;
            /**
             * Brings the rows up to date: the one path by which rows leave, besides a run's own successes. A row whose
             * publisher access went, or whose document is gone, goes (`drop` ends its check). With `untouched`, so
             * does a document listed only because its save was on its way, and which that save never changed: it is another
             * editor's to publish or discard, or to lose (`only` listed its document on purpose, touched or not).
             * A run calls it only before it plans (while it waits for saves and answers) and in `resume` after it: in
             * between the rows stay put, so every key it planned is either sent or counted not done.
             */
            const recheckRows = (untouched = true) => {
                syncOthers();
                let lost = false;
                const gone = [];
                for (const [key, row] of [...rows]) {
                    // `drop` notifies the sheet, which may have dropped this row already.
                    if (rows.get(key) !== row)
                        continue;
                    const state = session.documents.get(key);
                    if (accessGone(key)) {
                        drop(key, row);
                        lost = true;
                        continue;
                    }
                    if (state)
                        row.count.data = ` · ${changeCount(state)}`;
                    if (!untouched || only !== undefined || state?.touched === true || session.isSaving(key))
                        continue;
                    drop(key, row);
                    gone.push(key);
                }
                syncUploads();
                if (gone.length > 0) {
                    leftOut.push(...gone);
                    // The note lists every document left out; the live region says only what is new.
                    toast.announce(format(strings.bulkLeftOut, { keys: gone.join(", ") }));
                    leftOutNote.textContent = format(strings.bulkLeftOut, { keys: leftOut.join(", ") });
                    leftOutNote.hidden = false;
                }
                if ((gone.length === 0 && !lost) || rows.size > 0)
                    return;
                // The last row went: the sheet says there is nothing to publish, and Confirm leaves with the rows.
                confirm.disabled = true;
                const focusWasInside = body.contains(document.activeElement);
                body.replaceChildren(nothing(), uploadsApart, leftOutNote, othersNote);
                if (focusWasInside)
                    rescueFocus();
            };
            const showNotice = (row, text) => {
                row.notice?.remove();
                row.notice = element("div", { class: "cms-diff" }, [element("p", { class: "cms-error" }, [text])]);
                if (kind === "publish")
                    row.changes.before(row.notice);
                else
                    row.item.append(row.notice);
            };
            /** Starts the review over: until the diff has loaded again, a publish falls back to the session's version. */
            const review = (key, row) => {
                if (row.review)
                    session.endReview(key, row.review);
                row.review = session.startReview(key);
                const ticket = ++row.ticket;
                return fillChanges(key, row.changes, () => isOpen && ticket === row.ticket);
            };
            /**
             * Discarding a document with nothing published deletes it, revisions included. Reads the session each time, as a
             * write may have changed that since the sheet opened. Returns the warnings that weren't showing before.
             */
            const syncDeleteWarnings = () => {
                const added = [];
                if (kind !== "discard")
                    return added;
                for (const [key, row] of rows) {
                    const deletes = session.documents.get(key)?.publishedAt === null;
                    if (deletes && !row.deletes) {
                        const warning = format(strings.discardDeletes, { key });
                        row.deletes = element("div", { class: "cms-diff" }, [element("p", { class: "cms-error" }, [warning])]);
                        row.item.append(row.deletes);
                        added.push(warning);
                    }
                    else if (!deletes && row.deletes) {
                        row.deletes.remove();
                        row.deletes = undefined;
                    }
                }
                return added;
            };
            body.append(element("ul", { class: "cms-list" }, eligible.map((state) => {
                const changes = element("div", { class: "cms-diff" });
                const count = document.createTextNode(` · ${changeCount(state)}`);
                const readinessBlock = element("div");
                const item = element("li", { "data-key": state.key }, [
                    element("b", {}, [state.key]),
                    count,
                    ...(kind === "publish" ? [readinessBlock] : []),
                ]);
                // Publish notes the document's uploads; Discard says first what it does to them, redrawn as they change.
                const uploads = element("div", { class: "cms-diff" });
                uploadRows.set(state.key, uploads);
                if (kind === "publish")
                    item.append(changes, uploads);
                else
                    item.append(uploads);
                const row = {
                    item,
                    count,
                    changes,
                    notice: undefined,
                    deletes: undefined,
                    review: undefined,
                    ticket: 0,
                    readiness: readinessBlock,
                    drawn: "",
                    issueItems: new Map(),
                };
                rows.set(state.key, row);
                if (kind === "publish")
                    void review(state.key, row);
                return item;
            })));
            syncDeleteWarnings();
            syncOthers();
            body.append(heldNote, uploadsApart, othersNote, leftOutNote);
            syncUploads();
            watchUploads();
            for (const { key } of touched) {
                if (!session.isSaving(key))
                    continue;
                void writesSettled(key).then(() => {
                    // A run rechecks for itself.
                    if (isOpen && !running)
                        recheckRows();
                });
            }
            if (only !== undefined && kind === "publish" && !quiet) {
                for (const [key, row] of rows)
                    showNotice(row, format(strings.publishConflict, { key }));
            }
            /** Resolves once none of `keys` is waiting for an answer, or the sheet has closed. */
            const untilAnswered = (keys) => new Promise((resolve) => {
                let stop = () => { };
                const check = () => {
                    if (isOpen && confirmPlan(readiness.state(), keys).wait.length > 0)
                        return;
                    stop();
                    resolve();
                };
                stop = readiness.subscribe(check);
                check();
            });
            /** One issue of a not ready row: its message, and Go to field, or why there isn't one. */
            const issueItem = (key, issue, muted) => {
                let action = null;
                if (!muted && issue.status === "field") {
                    action = button(strings.readinessGoTo, () => {
                        const path = issue.path;
                        // In a refresh's gap no field can take focus or a mark: the sheet stays until its rows are redrawn (M11).
                        if (path === undefined || undressed)
                            return;
                        // Read before the sheet closes: closing it ends the row's answer (M5).
                        const marks = readiness.marks(key);
                        // The sheet closes first (its teardown ends the check), then the field scrolls in and takes focus.
                        sheet.close(false);
                        // A field in a stacked list's hidden item: its item shows first, so the field can take focus (P17).
                        // The record is the one the `focus` effect below takes, by readiness's own resolution, so the item
                        // shown and the field focused are the same in every copy.
                        const target = focusTarget(fields, key, path);
                        if (target)
                            revealStacked(target.element);
                        // Until the pointer moves, a field the scroll brings under it isn't hovered (M2).
                        follow.hoverHeld = true;
                        readiness.dispatch({ type: "goTo", key, path, marks });
                    }, "ghost", { "aria-label": format(strings.readinessGoToFor, { message: issue.message }) });
                }
                else if (!muted && (issue.status === "locked" || issue.status === "off")) {
                    action = element("span", { class: "cms-muted" }, [
                        issue.status === "locked" ? strings.readinessLocked : strings.readinessOffPage,
                    ]);
                }
                // "document" (an empty path) and "notEditing": the host's message only.
                return element("li", { class: "cms-readiness__item" }, [
                    element("span", { class: "cms-readiness__text" }, [issue.message]),
                    action,
                ]);
            };
            /**
             * Draws every row's check from the core's state and the page as it is: a row whose drawing would be the same keeps
             * its nodes, and a redrawn row keeps each issue item that shows the same thing, so focus on it stays.
             */
            const drawReadiness = () => {
                for (const [key, row] of rows) {
                    const doc = readiness.state().docs[key];
                    // What the row draws comes from the core: a count only from a list that has issues (review round 3).
                    const view = rowView(doc);
                    const resolved = view.kind === "issues" ? readiness.resolve(key, view.issues) : [];
                    const signature = doc ? `${view.kind}:${doc.phase}:${doc.ticket}:${JSON.stringify(resolved)}` : "none";
                    if (signature === row.drawn)
                        continue;
                    row.drawn = signature;
                    const focused = document.activeElement;
                    const focusWasInside = focused !== null && row.readiness.contains(focused);
                    const title = (count) => count === 1 ? strings.readinessOne : format(strings.readinessMany, { count });
                    const previous = row.issueItems;
                    row.issueItems = new Map();
                    let content = null;
                    if (view.kind === "checking") {
                        content = element("div", { class: "cms-diff" }, [
                            element("p", { class: "cms-muted", "aria-busy": "true" }, [format(strings.readinessChecking, { key })]),
                        ]);
                    }
                    else if (view.kind === "failed") {
                        content = element("div", { class: "cms-diff" }, [
                            element("p", { class: "cms-error" }, [format(strings.readinessFailed, { key })]),
                            button(strings.retry, () => readiness.dispatch({ type: "retry", key }), "ghost"),
                        ]);
                    }
                    else if (view.kind === "issues") {
                        const { stale } = view;
                        const items = resolved.map((issue) => {
                            let id = `${stale}|${JSON.stringify(issue)}`;
                            // The same issue twice: each keeps its own item.
                            while (row.issueItems.has(id))
                                id += "+";
                            const item = previous.get(id) ?? issueItem(key, issue, stale);
                            row.issueItems.set(id, item);
                            return item;
                        });
                        content = element("div", {
                            class: "cms-readiness",
                            ...(stale ? { "aria-busy": "true" } : { role: "group", "aria-label": title(resolved.length) }),
                        }, [
                            element("p", { class: stale ? "cms-readiness__title cms-muted" : "cms-readiness__title" }, [
                                title(resolved.length),
                            ]),
                            element("ul", { class: "cms-readiness__list" }, items),
                            stale ? element("p", { class: "cms-muted" }, [strings.readinessStale]) : null,
                        ]);
                    }
                    row.readiness.replaceChildren(...(content ? [content] : []));
                    if (!focusWasInside)
                        continue;
                    // Moving a node drops its focus: the kept one takes it back; else the row's first button, else the sheet's.
                    if (focused instanceof HTMLElement && row.readiness.contains(focused))
                        focused.focus();
                    else {
                        const first = row.readiness.querySelector("button");
                        if (first)
                            first.focus();
                        else
                            rescueFocus();
                    }
                }
            };
            /**
             * A press on the actions (Cancel, Confirm) is under way: from its primary `pointerdown` to its end
             * (`PRESS_ENDS`, or the window's blur). What would swap Confirm's text or move it under the pointer waits until the press is over, so
             * the click is not lost (WebKit): the blur's half-typed date line, and a readiness answer's row redraws (a row
             * dropped, a check drawn, with their focus handling), Confirm label and held note (review round 6). The sheet's
             * body is not a scroll area of its own, so a row growing moves Confirm. Bound: at most these three callbacks
             * wait, each run once, after the click, only if the sheet is still open.
             */
            let pressing = false;
            const afterPress = new Set();
            const unlessPressing = (run) => {
                if (pressing)
                    afterPress.add(run);
                else
                    run();
            };
            /** The rows as the readiness check now has them: a row that lost access leaves, the rest draw their check. */
            const syncRows = () => {
                // Checked when it runs, not only when scheduled (review round 8): a redraw that waited on a press and runs
                // in a refresh's undressed gap is skipped, and dress()'s sync redraws the rows afterwards.
                if (undressed)
                    return;
                // A row whose publisher access went (a 403, a refresh) leaves, as it does when its save never changed it;
                // during a run it stays until the run ends (`resume` rechecks), so the run's count stays true.
                if (!running && [...rows.keys()].some(accessGone))
                    recheckRows(false);
                drawReadiness();
            };
            const unsubscribeReadiness = kind === "publish"
                ? readiness.subscribe(() => {
                    // Between a refresh's scan and its dress no field is dressed: the rows redraw on dress()'s sync.
                    unlessPressing(syncRows);
                    unlessPressing(syncConfirm);
                })
                : () => { };
            const pastNote = element("div", { class: "cms-diff", id: uniqueId("cms-publish-at-note"), hidden: true });
            const publishAt = kind === "publish" && options.scheduling === true
                ? element("input", { class: "cms-input", type: "datetime-local", "aria-describedby": pastNote.id })
                : null;
            const at = () => (publishAt ? localToIso(publishAt.value) : undefined);
            /** Focus left "Publish at" while it was half-typed, and it still is. */
            let incompleteLeft = false;
            let shownReason;
            const inPast = () => {
                const when = at();
                return when !== undefined && new Date(when).getTime() <= Date.now();
            };
            /** Confirm's state from the rows and the date; focus it had moves on if it turns disabled (review round 4). */
            const syncConfirm = () => {
                if (running)
                    return;
                const hadFocus = document.activeElement === confirm;
                applyConfirm();
                if (hadFocus && confirm.disabled)
                    rescueFocus();
            };
            const applyConfirm = () => {
                const plan = kind === "publish" ? confirmPlan(readiness.state(), [...rows.keys()]) : undefined;
                const sending = plan ? plan.go.length + plan.wait.length : rows.size;
                const allHeld = plan !== undefined && rows.size > 0 && sending === 0;
                const someHeld = plan !== undefined && plan.held.length > 0 && !allHeld;
                const heldText = allHeld
                    ? strings.readinessAllHeld
                    : someHeld
                        ? format(strings.readinessSkipNote, { held: plan.held.length, total: rows.size })
                        : "";
                if (heldNote.textContent !== heldText)
                    heldNote.textContent = heldText;
                heldNote.hidden = heldText === "";
                const scheduling = publishAt !== null && at() !== undefined;
                const heldLabel = scheduling ? strings.scheduleSome : strings.publishSome;
                const heldTitle = someHeld ? format(heldLabel, { ready: sending, total: rows.size }) : undefined;
                if (!publishAt) {
                    if (heldTitle !== undefined && confirm.textContent !== heldTitle)
                        confirm.textContent = heldTitle;
                    if (heldTitle === undefined && kind === "publish" && confirm.textContent !== strings.publish)
                        confirm.textContent = strings.publish;
                    confirm.disabled = allHeld || rows.size === 0;
                    return;
                }
                // Setting `min`, even to the same value, empties a half-typed datetime-local in Chromium.
                const min = localInputValue(new Date());
                if (!publishAt.validity.badInput && publishAt.min !== min)
                    publishAt.min = min;
                const label = heldTitle ?? (at() !== undefined ? strings.schedule : strings.publish);
                // Runs on the blur a click on Confirm causes: replacing its text then loses that click in WebKit.
                if (confirm.textContent !== label)
                    confirm.textContent = label;
                const past = inPast();
                // A half-typed date reads as empty; publishing right now would be the wrong guess.
                const incomplete = publishAt.validity.badInput;
                if (!incomplete)
                    incompleteLeft = false;
                // Every date is half-typed while it is being typed, so that reason waits until focus leaves the input.
                const reason = past ? strings.scheduleInPast : incompleteLeft ? strings.scheduleIncomplete : undefined;
                if (reason !== shownReason) {
                    if (reason !== undefined)
                        toast.announce(reason);
                    shownReason = reason;
                    pastNote.hidden = reason === undefined;
                    pastNote.replaceChildren(...(reason !== undefined ? [element("p", { class: "cms-error" }, [reason])] : []));
                    if (reason !== undefined)
                        publishAt.setAttribute("aria-invalid", "true");
                    else
                        publishAt.removeAttribute("aria-invalid");
                }
                confirm.disabled = incomplete || past || allHeld || rows.size === 0;
            };
            /**
             * Back to a sheet that can be confirmed, after a run that left something to do. The rows the run kept in place
             * (access lost meanwhile) leave now; if none is left, the sheet says so and nothing can be confirmed.
             */
            const resume = () => {
                running = false;
                // Lost access only: a row the run failed keeps its notice, whatever its save state now.
                recheckRows(false);
                if (rows.size === 0)
                    return;
                if (publishAt)
                    publishAt.disabled = false;
                syncConfirm();
                // A disabled Confirm can't take focus: it goes where a disabled Confirm sends it.
                if (confirm.disabled)
                    rescueFocus();
                else
                    confirm.focus();
            };
            const confirm = button(kind === "publish" ? strings.publish : strings.discard, async () => {
                if (running)
                    return;
                // `min` isn't enforced on typed values, and the clock may have passed this time since it was typed. A
                // half-typed date reads as no date, so it would publish now.
                if (inPast() || publishAt?.validity.badInput === true) {
                    syncConfirm();
                    return;
                }
                running = true;
                confirm.disabled = true;
                if (publishAt)
                    publishAt.disabled = true;
                // Focus can't stay on a disabled button, and Cancel is what a run still offers.
                cancel.focus();
                // A document listed only for a save on its way waits to see whether that save changed it. One already
                // changed needs no wait: its write goes on the chain behind its saves.
                const unconfirmed = [...rows.keys()].filter((key) => only === undefined && session.documents.get(key)?.touched !== true);
                await Promise.all(unconfirmed.map(writesSettled));
                if (!isOpen)
                    return;
                recheckRows();
                if (rows.size === 0)
                    return;
                // Rows still being asked wait for their answer: each ends within the check's own timeout.
                if (kind === "publish")
                    await untilAnswered([...rows.keys()]);
                if (!isOpen)
                    return;
                recheckRows();
                if (rows.size === 0)
                    return;
                const plan = kind === "publish" ? confirmPlan(readiness.state(), [...rows.keys()]) : undefined;
                // A row asked again after the wait ended (a Retry, a write) goes with the ready ones, fail open: the server
                // is the gate, and every listed row is sent, held or reported (review round 8).
                const sendable = plan ? [...plan.go, ...plan.wait] : [...rows.keys()];
                if (plan && sendable.length === 0) {
                    // Every row is held back: nothing goes, and the sheet says why (Confirm is disabled).
                    resume();
                    return;
                }
                const held = plan?.held ?? [];
                // A document can lose its published version while the sheet is open. Say so before acting on it.
                const newWarnings = syncDeleteWarnings();
                if (newWarnings.length > 0)
                    toast.announce(newWarnings.join(" "));
                if (newWarnings.length > 0 || inPast()) {
                    resume();
                    return;
                }
                const when = at();
                const action = kind === "discard" ? strings.discard : when !== undefined ? strings.schedule : strings.publish;
                const keys = sendable;
                for (const [key, row] of rows) {
                    row.notice?.remove();
                    row.notice = undefined;
                    // Nothing reviewed yet: this goes out on the session's version, even if the diff arrives meanwhile.
                    if (row.review && row.review.version === undefined) {
                        session.endReview(key, row.review);
                        row.review = undefined;
                    }
                }
                const failed = [];
                for (const key of keys) {
                    // Closing the sheet stops what hasn't started; its reviews have ended, and nobody is looking.
                    if (!isOpen)
                        break;
                    const row = rows.get(key);
                    // Its publisher access went during the run: not sent, and its row (still there) counts it as not done.
                    if (!row || accessGone(key))
                        continue;
                    inFlight = key;
                    try {
                        if (kind === "publish")
                            await publish(key, when, row.review);
                        else
                            await discard(key);
                        drop(key, row);
                    }
                    catch (error) {
                        // Reported below and by `lifecycle`; carry on with the rest.
                        failed.push({ key, error });
                        if (!isOpen && row.review)
                            session.endReview(key, row.review);
                    }
                    inFlight = undefined;
                }
                const total = keys.length;
                const notDone = keys.filter((key) => rows.has(key));
                // Only while editing: Done hides a toast that offers it, and a sheet opened outside editing has no Go to field.
                const showHeld = editing && held.length > 0
                    ? [
                        {
                            label: strings.readinessShow,
                            // Every held document, not only the first.
                            onClick: () => openBulk("publish", publishButton, held, true),
                            variant: "primary",
                        },
                    ]
                    : [];
                const closeToast = { label: strings.close, onClick: () => toast.hide(), variant: "ghost" };
                if (notDone.length === 0) {
                    if (held.length > 0) {
                        const skipped = when !== undefined ? strings.readinessScheduledSkipped : strings.readinessSkipped;
                        heldToastToken = toast.show(format(skipped, { done: total, total: total + held.length, keys: held.join(", ") }), "info", [...showHeld, closeToast]);
                    }
                    else if (total > 1)
                        toast.show(format(strings.bulkDone, { action, total }), "saved");
                    if (isOpen)
                        sheet.close();
                    return;
                }
                const stopped = notDone.length > failed.length;
                // The counts are over the documents sent; the held ones follow in a sentence of their own (review round 4).
                const message = [
                    format(stopped ? strings.bulkStopped : strings.bulkPartial, {
                        action,
                        total,
                        done: total - notDone.length,
                        keys: notDone.join(", "),
                    }),
                    ...(held.length > 0 ? [format(strings.readinessHeldAlso, { keys: held.join(", ") })] : []),
                ].join(" ");
                let shown;
                if (stopped && failed.length === 0) {
                    // Nothing went wrong, but it names what didn't go out, so it mustn't hide itself.
                    shown = toast.show(message, "info", [...showHeld, closeToast]);
                }
                else if (total > 1 || held.length > 0) {
                    // An error toast has its own Close. A single failure alone is said by `lifecycle` and the row.
                    shown = toast.show(message, "error", showHeld);
                }
                if (showHeld.length > 0)
                    heldToastToken = shown;
                if (!isOpen)
                    return;
                syncDeleteWarnings();
                await Promise.all(failed.map(({ key, error }) => {
                    const row = rows.get(key);
                    if (!row)
                        return undefined;
                    // The server's rule refused it: the row draws the issues, as a check would have.
                    const refused = issuesOfRefusal(error);
                    if (refused.length > 0) {
                        readiness.dispatch({ type: "refused", key, issues: refused });
                        return undefined;
                    }
                    const conflict = kind === "publish" ? strings.publishConflict : strings.actionConflict;
                    showNotice(row, failureText(action, key, error, conflict));
                    return kind === "publish" && isConflict(error) ? review(key, row) : undefined;
                }));
                if (!isOpen)
                    return;
                resume();
            }, kind === "publish" ? "primary" : "danger");
            const cancel = button(strings.cancel, () => sheet.close(), "ghost");
            const actions = element("div", { class: "cms-sheet__actions" }, [cancel, confirm]);
            /**
             * Every way a press ends without a click to wait for (review round 7): the release, a cancel, a context menu (a
             * long touch), a lost capture, and the window losing focus (a release outside the browser never arrives).
             */
            const PRESS_ENDS = ["pointerup", "pointercancel", "contextmenu", "lostpointercapture"];
            const unlistenPress = () => {
                for (const type of PRESS_ENDS)
                    window.removeEventListener(type, endPress, true);
                window.removeEventListener("blur", endOnWindowBlur);
            };
            // Not captured: an element's blur (the date input's, on this very press) doesn't reach it, only the window's.
            const endOnWindowBlur = (event) => {
                if (event.eventPhase === Event.AT_TARGET)
                    endPress();
            };
            const endPress = () => {
                unlistenPress();
                if (!pressing)
                    return;
                pressing = false;
                const waiting = [...afterPress];
                afterPress.clear();
                // After the click that this release dispatches. Escape, Cancel or Close may have ended the sheet meanwhile.
                if (waiting.length > 0) {
                    setTimeout(() => {
                        if (isOpen)
                            for (const run of waiting)
                                run();
                    }, 0);
                }
            };
            actions.addEventListener("pointerdown", (event) => {
                // Only a press that can click: the primary mouse button, or the primary touch or pen contact.
                const primary = event.button === 0 && (event.pointerType === "mouse" || event.isPrimary);
                if (pressing || !primary)
                    return;
                pressing = true;
                for (const type of PRESS_ENDS)
                    window.addEventListener(type, endPress, true);
                window.addEventListener("blur", endOnWindowBlur);
            });
            if (publishAt) {
                publishAt.min = localInputValue(new Date());
                publishAt.addEventListener("input", syncConfirm);
                publishAt.addEventListener("change", syncConfirm);
                // Clearing a date's last segments changes no `value`, so no `input` fires; the key's release still says so.
                publishAt.addEventListener("keyup", syncConfirm);
                const settleLeft = () => {
                    // Escape, Cancel or Close may have ended the sheet: nobody is left to tell.
                    if (!isOpen)
                        return;
                    if (publishAt.validity.badInput)
                        incompleteLeft = true;
                    syncConfirm();
                };
                // A press on Cancel or Publish blurs the input before its click. The line would push the buttons down under
                // the pointer and lose that click, so it waits until the press is over.
                publishAt.addEventListener("blur", () => {
                    if (pressing)
                        afterPress.add(settleLeft);
                    else
                        setTimeout(settleLeft, 0);
                });
                body.append(element("label", { class: "cms-field-label" }, [strings.publishAt, publishAt]), pastNote);
            }
            body.append(actions);
            if (kind === "publish") {
                // The sheet owns every request: one per listed document, asked now, after its writes settle (#84).
                readiness.dispatch({ type: "sheetOpened", keys: [...rows.keys()] });
                syncConfirm();
            }
            return () => {
                isOpen = false;
                // A press still under way has nothing left to change.
                unlistenPress();
                pressing = false;
                afterPress.clear();
                unsubscribeReadiness();
                if (kind === "publish")
                    readiness.dispatch({ type: "sheetClosed" });
                unwatchUploads();
                for (const [key, row] of rows)
                    if (row.review && key !== inFlight)
                        session.endReview(key, row.review);
            };
        }, opener);
    }
    /** After a publish outside the sheet conflicted: the sheet, on that one document's updated diff. */
    function reviewConflict(key) {
        openBulk("publish", publishButton, [key]);
    }
    function openRevisions(opener) {
        const keys = [...groupByDocument(fields).keys()];
        const recent = touchedDocuments().at(-1)?.key ?? keys[0];
        openSheet(strings.revisions, (body) => {
            const picker = element("select", { class: "cms-input", "aria-label": strings.chooseDocument }, keys.map((key) => element("option", { value: key }, [key])));
            if (recent)
                picker.value = recent;
            const list = element("ol", { class: "cms-list cms-revisions", "aria-live": "polite" });
            const documentActions = element("div", { class: "cms-sheet__actions" });
            let request = 0;
            /** Swaps the drawer's actions for a prompt; nothing is written until Confirm. */
            const askFirst = (prompt, act, refocus) => {
                const confirm = button(strings.confirm, async () => {
                    confirm.disabled = true;
                    cancel.disabled = true;
                    try {
                        await act();
                    }
                    catch {
                        // Reported through the toast by the api call.
                    }
                    renderActions();
                    void load();
                    picker.focus();
                }, "danger");
                const cancel = button(strings.cancel, () => {
                    renderActions();
                    refocus();
                }, "ghost");
                documentActions.replaceChildren(element("p", {}, [prompt]), cancel, confirm);
                cancel.focus();
            };
            const renderActions = () => {
                const key = picker.value;
                const state = session.documents.get(key);
                documentActions.replaceChildren();
                if (!state?.access.publish || state.publishedAt === null)
                    return;
                const unpublish = button(strings.unpublish, () => askFirst(format(strings.unpublishConfirm, { key }), () => api.unpublish(key), () => documentActions.querySelector("button")?.focus()), "danger");
                documentActions.append(unpublish);
            };
            const load = async () => {
                const ticket = ++request;
                const key = picker.value;
                const canRestore = session.documents.get(key)?.access.edit === true;
                list.replaceChildren();
                try {
                    const revisions = await client.revisions(key);
                    if (ticket !== request)
                        return;
                    if (revisions.length === 0)
                        list.append(element("li", { class: "cms-muted" }, [strings.noRevisions]));
                    for (const revision of revisions) {
                        const restore = canRestore
                            ? button(strings.restore, () => askFirst(format(strings.restoreConfirm, {
                                action: revision.action,
                                time: formatTime(revision.createdAt),
                                key,
                            }), () => api.restoreRevision(key, revision.id), () => restore?.focus()), "ghost", { "aria-label": format(strings.restoreRevisionLabel, { id: revision.id }) })
                            : null;
                        list.append(element("li", { "data-revision": String(revision.id) }, [
                            format(strings.revisionLine, {
                                action: revision.action,
                                actor: revision.actor ?? strings.unknownActor,
                            }),
                            " · ",
                            element("time", { datetime: revision.createdAt }, [formatTime(revision.createdAt)]),
                            " ",
                            restore,
                        ]));
                    }
                }
                catch (error) {
                    if (ticket === request)
                        list.append(element("li", { class: "cms-error" }, [errorMessage(error, strings)]));
                }
            };
            picker.addEventListener("change", () => {
                renderActions();
                void load();
            });
            body.append(picker, documentActions, list);
            if (keys.length > 0) {
                renderActions();
                void load();
            }
            return () => {
                request += 1;
            };
        }, opener);
    }
    for (const panel of options.panels ?? []) {
        const opener = button(panel.label, () => openSheet(panel.label, (body) => {
            const mounted = panel.mount(body, api);
            return () => mounted.destroy();
        }, opener));
        opener.dataset.panel = panel.id;
        actions.append(opener);
    }
    const revisionsButton = button(strings.revisions, () => openRevisions(revisionsButton), "ghost");
    const doneButton = button(strings.done, () => requestDone(), "ghost");
    /**
     * Done (rule 5): the open widget leaves first (an upload it holds goes on in the background). Anything uploading,
     * processing or ready gets the Finish editing sheet before anything is torn down; otherwise Done goes ahead. The
     * sheet follows the registry while it is open, and never finishes by itself: only its buttons do.
     */
    function requestDone() {
        openTicket += 1;
        closeActive(false, true);
        if (nextOf(lifecycleStep({ type: "doneRequested", known: tasks.known() }).effects) === "done") {
            finishDone();
            return;
        }
        openSheet(strings.mediaFinishTitle, (body) => {
            const epoch = editEpoch;
            /** The entries the sheet has listed: a failure among them keeps it open, with its Retry. */
            const listed = new Set();
            const text = element("div", {});
            const row = element("div", { class: "cms-sheet__actions" });
            let view;
            /** The failures the failed view's actions were built for: a change rebuilds them (finding 6). */
            let failedShown = "";
            /** Save and finish is waiting for its saves: the sheet stays as it is until they settle. */
            let saving = false;
            const finish = () => {
                finishSync = undefined;
                lifecycleStep({ type: "finishDiscard" });
                sheet.close(false);
                finishDone();
            };
            // Esc and Close close the sheet: they mean Keep uploading, or keep editing.
            const keep = button(strings.mediaKeepUploading, () => sheet.close(), "primary");
            // Ruling (2026-11-29, finding 9): Stop and finish stops the running and failed uploads only. Ready values left
            // switch the sheet to Save and finish / Discard upload; with none, Done goes ahead.
            const stop = button(strings.mediaStopAndFinish, () => {
                saving = true;
                let next;
                try {
                    next = nextOf(lifecycleStep({ type: "finishStop" }).effects);
                }
                finally {
                    saving = false;
                }
                if (next === "sync")
                    sync();
                else
                    finish();
            }, "danger");
            const discardAll = button(strings.mediaDiscardUpload, () => finish(), "danger");
            const saveAll = button(strings.mediaSaveAndFinish, async () => {
                if (saving)
                    return;
                const slots = tasks.holding().map((entry) => session.slot(entry.key, entry.path));
                // Its saves redraw nothing until they settle.
                saving = true;
                try {
                    const { effects, commits } = lifecycleStep({ type: "saveAll" });
                    // A list write on its way: nothing was written over it, and the editor was told why.
                    if (effects.some((effect) => effect.kind === "announce"))
                        return;
                    saveAll.disabled = true;
                    discardAll.disabled = true;
                    await Promise.allSettled(commits);
                }
                finally {
                    // A throw in the step must not leave the sheet stuck: it redraws again either way.
                    saving = false;
                    saveAll.disabled = false;
                    discardAll.disabled = false;
                }
                // The token: this sheet, in the same edit session, still open.
                if (destroyed || !editing || editEpoch !== epoch || finishSync !== sync)
                    return;
                // A save that didn't land (failed, or held as a conflict) is the editor's to decide: Done waits for it.
                const next = nextOf(lifecycleStep({ type: "finishSettled", failed: slots.some((slot) => slot.state === "failed") }).effects);
                if (next === "close") {
                    finishSync = undefined;
                    sheet.close(false);
                }
                else if (next === "sync")
                    sync();
                else
                    finish();
            }, "primary");
            const runningText = (running) => {
                const [first] = running;
                const state = first ? tasks.stateOf(first) : undefined;
                const percent = state?.phase === "running" ? state.percent : null;
                // An unknown percent is left out, never shown as 0%.
                return running.length === 1 && first
                    ? percent === null
                        ? format(strings.mediaUploadPendingOneUnknown, { label: first.label })
                        : format(strings.mediaUploadPendingOne, { label: first.label, percent })
                    : format(strings.mediaUploadsPending, { count: running.length, labels: labelsOf(running) });
            };
            const readyText = (ready) => ready.length === 1 && ready[0]
                ? format(strings.mediaReadyPendingOne, { label: ready[0].label })
                : format(strings.mediaReadyPending, { count: ready.length, labels: labelsOf(ready) });
            const sync = () => {
                if (saving)
                    return;
                for (const entry of tasks.pending())
                    listed.add(entry.id);
                const running = tasks.running();
                const ready = tasks.holding();
                const failed = tasks.failed().filter((entry) => listed.has(entry.id));
                const next = finishView(tasks.all(), listed, (entry) => tasks.phase(entry));
                if (next === undefined) {
                    // Everything it listed went another way (saved from its toast, dropped by a page event): nothing is left
                    // to decide, and Done is the editor's to press again.
                    finishSync = undefined;
                    sheet.close();
                    return;
                }
                const lines = [];
                if (running.length > 0)
                    lines.push(element("p", {}, [runningText(running)]));
                for (const entry of failed) {
                    const state = tasks.stateOf(entry);
                    if (state.phase !== "failed")
                        continue;
                    // A broken task has nothing to retry: its line carries its own Open, apart from the sheet's Retry.
                    const open = entry.broken && state.action ? [" ", button(state.action.label, state.action.run, "ghost")] : [];
                    lines.push(element("p", { class: "cms-error" }, [state.message, ...open]));
                }
                if (ready.length > 0)
                    lines.push(element("p", {}, [readyText(ready)]));
                text.replaceChildren(...lines);
                const failedNow = failed.map((entry) => entry.slotId).join("\n");
                if (next === view && (next !== "failed" || failedNow === failedShown))
                    return;
                view = next;
                failedShown = failedNow;
                const focusWasInside = sheet.node.contains(document.activeElement);
                if (next === "running")
                    row.replaceChildren(keep, stop);
                else if (next === "ready")
                    row.replaceChildren(saveAll, discardAll);
                else {
                    // One Retry for every failure listed that can be retried: each runs its own action (Retry, Keep waiting).
                    // Broken ones have their Open on their line instead.
                    const recover = failed.flatMap((entry) => {
                        const state = tasks.stateOf(entry);
                        return !entry.broken && state.phase === "failed" && state.action ? [state.action] : [];
                    });
                    const [first] = recover;
                    const label = first && recover.every((action) => action.label === first.label) ? first.label : strings.retry;
                    const retry = button(label, () => {
                        for (const action of recover)
                            action.run();
                    }, "primary");
                    row.replaceChildren(...(recover.length > 0 ? [retry] : []), stop);
                }
                if (focusWasInside)
                    row.querySelector("button")?.focus();
            };
            body.append(text, row);
            finishSync = sync;
            sync();
            return () => {
                if (finishSync === sync)
                    finishSync = undefined;
            };
        }, doneButton);
    }
    function finishDone() {
        setEditing(false);
        options.onExit?.();
    }
    const discardButton = button(strings.discard, () => openBulk("discard", discardButton), "danger");
    const publishButton = button(strings.publish, () => openBulk("publish", publishButton), "primary");
    actions.append(revisionsButton, doneButton, discardButton, publishButton);
    function failureText(action, key, error, conflict = strings.actionConflict) {
        return format(isConflict(error) ? conflict : strings.actionFailed, {
            action,
            key,
            message: errorMessage(error, strings),
        });
    }
    /**
     * A lifecycle write on the document's chain. `task` applies the result itself, so the chain doesn't release until the
     * session is up to date (see `Session.run`). A failure becomes a toast and is rethrown to the caller. Starting one
     * cancels a popover still waiting on its fetch.
     */
    async function lifecycle(action, key, task, conflict = strings.actionConflict) {
        openTicket += 1;
        try {
            return await session.run(key, task);
        }
        catch (error) {
            // A refused landing, for every lifecycle action (Publish, Discard, Restore, Unpublish, a list write). After
            // `destroy()` nothing is said (list-landing.ts): the chrome is gone, and the toast would also start the live
            // region's timer. The caller still gets the error.
            if (may("refused", "toast"))
                toast.show(failureText(action, key, error, conflict), "error");
            throw error;
        }
    }
    // A field left open through a catch-up (#48, ruled 2026-11-23, option A):
    // - A catch-up is `guarded` adopting a 409's `current` (Discard, Restore, Unpublish, list writes). Publish's repaint
    //   is not one.
    // - One step for every document the session takes from another editor: a catch-up, Keep mine taking a held 409's
    //   `current`, Take theirs taking it (`Session.take`). It adopts the document, re-points every conflict held for its
    //   key to it, and raises `took`, the chrome's one path: that marks the widget open on that key (`theirs`), unless
    //   the widget's slot has a save queued or on the wire. That save goes out after the take whatever the widget does,
    //   and the widget started from it (Keep mine queues its own save before taking, so a widget on its slot is one).
    //   A catch-up also repaints the document's fields; Keep mine and Take theirs repaint only their own field.
    // - A popover still waiting on its read when a catch-up lands starts from the adopted document, unmarked: nothing is
    //   typed yet and the page already shows that document (`Session.document` hands an overtaken read the adopted one;
    //   `openField` checks the version for a read that settled first).
    // - A marked widget sends nothing. A commit that changed the value (leaving it, Enter, a swap's
    //   `closeActive(false, true)`) is held through `Session.holdConflict`, as a save answered with a 409 is. A commit
    //   equal to the adopted value shows it, and settles a conflict already held as Take theirs does (hiding only that
    //   conflict's toast). Esc or an unchanged commit shows the adopted value, or, on a slot already holding a conflict,
    //   raises that conflict again. After destroy it holds nothing and shows nothing, and no save answered after destroy
    //   shows a toast.
    // - Restore cancels a widget marked on its document instead of committing it (`ActiveWidget.cancel`): a hold made
    //   then would be cleared, unseen, by the restore's `clearFailed`. The field shows the adopted value, or the value
    //   already held or failed there, and the restore repaints it as it does every field.
    // - A slot holding a conflict sends only through Keep mine: `save` re-holds, `retry` does nothing. Every hold, the
    //   same value again included, raises the conflict toast, so Keep mine is always on offer once its toast is gone.
    // Invariants:
    // - A held conflict's document is never older than the last document the session took for its key: `Session.take`
    //   re-points every held slot of the key to it. The one exception is a held 409's `current` newer than it, which is
    //   the server's later word and is taken when that slot is decided.
    // - So Keep mine and Take theirs decide about the document the session stands on for that hold, and Take theirs
    //   repaints the field from it.
    // - A hold records its origin (`SaveSlot.conflictCaughtUp`), set and cleared with the conflict in
    //   `Session.setConflict` only. A hold the session took (`holdConflict`, re-pointed by `take`) is taken again by Keep
    //   mine and Take theirs only when newer than the session's version: its own writes since may have passed it. A
    //   409's `current` held by a field save is the server's latest and is always taken, older included (a document
    //   deleted and recreated restarts at version 1).
    // - `theirs` is set only by `took`, on the one open widget, to the newest document taken for its key, and read only
    //   by that widget's commit or cancel.
    // - `conflictToasts` holds at most one token per slot id, replaced by each conflict toast and dropped by Take theirs.
    /**
     * Repaints the document's fields from a payload the session just took. A field with a save on its way keeps what the
     * editor committed. `closeOpen` is for writes that replace the content under an open widget.
     */
    function repaint(key, payload, closeOpen) {
        // A catch-up landing (list-landing.ts). After `destroy()` only the content: no widget, field state or page request
        // (#68, review round 2).
        const fieldState = may("caught-up", "field-state");
        noteLanded(key);
        for (const record of fields) {
            if (record.info.key !== key || session.committedValue(key, record.info.path))
                continue;
            if (fieldState && active?.record === record) {
                if (!closeOpen)
                    continue;
                closeActive(false);
            }
            if (may("caught-up", "render"))
                render(record, valueAtPath(payload, record.info.path), true);
            if (fieldState)
                showField(record, "idle");
        }
        // A list's items may have come or gone with the content: only the page can draw them. Never after `destroy()`.
        if (may("caught-up", "page"))
            void swapLists(key);
    }
    /**
     * The rule for Unpublish, Restore and Discard: send the version this session knows, and on a conflict do nothing but
     * catch up, so the page shows what the editor is deciding about. `task` receives the version to send.
     */
    function guarded(key, task) {
        return async () => {
            try {
                return await task(session.documents.get(key)?.version);
            }
            catch (error) {
                if (isConflict(error) && error.current) {
                    session.catchUp(error.current);
                    repaint(key, error.current.payload, false);
                    updateBar();
                }
                else if (isConflict(error))
                    await catchUpWithoutCurrent(key);
                throw error;
            }
        };
    }
    /**
     * A 409 without `current`: the server leaves it out for a caller `canEdit` does not allow (one who may publish but
     * not edit). The session takes the version from one summary read so the next try can succeed; it repaints nothing,
     * as the caller edits no field of that document. Runs inside the write's task, on the document's chain. Nothing is
     * read after `destroy()`. Bound: one read per such conflict (`Session.catchUpWithoutCurrent`), no retry.
     */
    async function catchUpWithoutCurrent(key) {
        if (destroyed)
            return;
        const before = session.documents.get(key);
        const couldPublish = before?.access.publish === true;
        const version = before?.version;
        if (!(await session.catchUpWithoutCurrent(key)) || destroyed)
            return;
        const now = session.documents.get(key);
        // The summary may take publish access away: an open sheet's check of it ends. Else a new version is a draft
        // change, and a listed row asks again (review round 6).
        // Taken only when the caller may not edit: the marks go whatever happened to publish access (#102).
        readiness.dispatch({ type: "editLost", key });
        if (couldPublish && now?.access.publish !== true)
            readiness.dispatch({ type: "accessLost", key });
        else if (now && now.version !== version)
            readiness.dispatch({ type: "catchUp", key });
        updateBar();
    }
    async function publish(key, at, review) {
        const document = await lifecycle(strings.publish, key, async () => {
            const expectedVersion = session.publishVersion(key, review);
            const known = session.documents.get(key)?.version;
            const written = await client
                .publish(key, { ...(at !== undefined ? { at } : {}), expectedVersion })
                .catch(async (error) => {
                // With `current` the review reads the document afresh and decides. Without it the caller may not edit, so
                // it has no review (`GET document` is edit-gated): the summary's version is what its next publish sends.
                if (isConflict(error) && !error.current)
                    await catchUpWithoutCurrent(key);
                throw error;
            });
            // Scheduled, not published: the draft is still this session's change until it goes live.
            if (at !== undefined)
                session.applyWrite(expectedVersion, written);
            else
                session.settle(key, written);
            readiness.dispatch({ type: "published", key });
            // The sheet reviewed another editor's version: a panel's text read before it is behind (`basedOn`).
            if (expectedVersion !== undefined && expectedVersion !== known)
                session.tookForeign(key, expectedVersion);
            // The sheet showed a change this page hasn't: the session is at that version now, so the page must be too.
            if (expectedVersion !== known)
                repaint(key, written.payload, false);
            updateBar();
            return written;
        }, strings.publishConflict);
        if (at !== undefined) {
            toast.show(format(strings.scheduled, { key, time: formatTime(document.scheduledAt ?? at) }), "saved");
            return;
        }
        toast.show(format(strings.published, { key }), "saved");
    }
    function publishNow(key) {
        publish(key, undefined).catch((error) => {
            if (isConflict(error))
                reviewConflict(key);
        });
    }
    /** The entries of `key` a Discard or Restore finds when it starts: the ones its success drops (rule 4). */
    function entriesOf(key) {
        return tasks
            .all()
            .filter((entry) => entry.key === key)
            .map((entry) => entry.id);
    }
    /** After a successful Discard or Restore: the entries it found that are still the slot's go; returns those named. */
    function dropFound(reason, found) {
        return namedBy(lifecycleStep({ type: "pageDrop", reason, found }).effects);
    }
    async function discard(key) {
        const found = entriesOf(key);
        // A failure throws past this: its entries stay as they were, running or ready, and nothing is written.
        const document = await discardNow(key);
        const stopped = dropFound("discard", found);
        toast.show(format(document ? strings.discarded : strings.discardedNeverPublished, { key }) +
            stoppedNote(strings.discard, stopped), "saved");
    }
    async function discardNow(key) {
        return lifecycle(strings.discard, key, guarded(key, async (expectedVersion) => {
            const written = await client.discard(key, { expectedVersion });
            session.clearFailed(key);
            forgetRemovals(key);
            session.settle(key, written);
            // The session holds the outcome: the marks go before the page is repainted, and a listed row asks again about the
            // new draft (review round 5).
            if (written) {
                readiness.dispatch({ type: "discard", key });
                repaint(key, written.payload, true);
            }
            else {
                // Never published: the store deleted it, so there is nothing left to edit.
                for (const list of lists)
                    if (list.info.key === key)
                        list.detach?.();
                for (const record of fields) {
                    if (record.info.key !== key)
                        continue;
                    if (active?.record === record)
                        closeActive(false);
                    record.detach?.();
                    record.editable = false;
                    record.reason = strings.unknownDocument;
                    withoutDocument.add(record);
                }
                session.documents.delete(key);
                // Its fields left the editor: the groups are decided again (one left with fewer than two members goes), and
                // the crossing check is queued.
                if (!destroyed && editing)
                    attachGroups();
                // Not asked about: its check ends here, before any request goes out, and its row then leaves the open sheet
                // (review round 6).
                readiness.dispatch({ type: "gone", key });
                readiness.dispatch({ type: "accessLost", key });
            }
            updateBar();
            return written;
        }));
    }
    async function unpublish(key) {
        await lifecycle(strings.unpublish, key, guarded(key, async (expectedVersion) => {
            session.applyWrite(expectedVersion, await client.unpublish(key, { expectedVersion }));
            // Nothing changed in the draft, but it is no longer live: that is something to publish.
            session.touch(key);
            updateBar();
        }));
        toast.show(format(strings.unpublished, { key }), "saved");
    }
    async function restoreRevision(key, revisionId) {
        // An edit still open goes onto the chain first, so the restore lands after it rather than under it. One marked on
        // this document would only be held, and a restore that succeeds clears what is held: it is cancelled instead.
        if (active?.theirs && active.record.info.key === key)
            active.cancel();
        else
            closeActive(false, true);
        const found = entriesOf(key);
        await restoreNow(key, revisionId);
        const stopped = dropFound("restore", found);
        toast.show(format(strings.restored, { key }) + stoppedNote(strings.restore, stopped), "saved");
    }
    async function restoreNow(key, revisionId) {
        await lifecycle(strings.restore, key, guarded(key, async (expectedVersion) => {
            const before = await session.document(key).then((current) => current.payload, () => undefined);
            const written = await client.restoreRevision(key, revisionId, { expectedVersion });
            session.applyWrite(expectedVersion, written);
            session.clearFailed(key);
            forgetRemovals(key);
            readiness.dispatch({ type: "restore", key });
            session.touch(key, diffPayloads(before, written.payload).map((entry) => entry.path));
            repaint(key, written.payload, true);
            updateBar();
        }));
    }
    /** Takes the page's fields and lists afresh. A field's emptied state carries over to the same element. */
    function scan() {
        for (const record of fields)
            record.detach?.();
        for (const list of lists)
            list.detach?.();
        for (const group of groups)
            group.detach?.();
        const previous = byElement;
        fields = scanFields(scanRoot);
        byElement = new Map(fields.map((record) => [record.element, record]));
        for (const record of fields)
            record.cleared = previous.get(record.element)?.cleared;
        lists = scanLists(scanRoot);
        groups = scanGroups(scanRoot, groupWarnings);
        // Every outline just went: the signs go with them, and come back as the fields are dressed.
        queueSigns();
    }
    /** Marks each field editable or locked from what the session knows, and dresses fields and lists while editing. */
    function dress() {
        undressed = false;
        for (const record of fields)
            dressRecord(record);
        if (editing) {
            for (const list of lists)
                attachListRecord(list);
            attachGroups();
            // The stacked lists the refresh dressed, or no longer dresses, reach the row (B9, Q9).
            queueRowLists();
        }
        itemTools.dressed();
        updateBar();
        syncMediaChrome();
        syncBadge();
        readiness.sync();
    }
    function dressRecord(record) {
        const state = session.documents.get(record.info.key);
        record.editable = state?.access.edit === true;
        record.reason = record.editable
            ? undefined
            : loadError
                ? strings.loadFailed
                : state
                    ? strings.notEditable
                    : strings.unknownDocument;
        if (!loadError && !state)
            withoutDocument.add(record);
        else
            withoutDocument.delete(record);
        if (isMedia(record))
            checkMediaField(record.element, mediaWarnings);
        if (editing)
            attachRecord(record);
    }
    /** Shows a panel's landed write in the fields it overlaps (all of the document's without `paths`), or those inside `within`. */
    function showWritten(key, paths, payload, within) {
        for (const record of fields) {
            const { info } = record;
            if (info.key !== key || (paths && !paths.some((path) => overlaps(path, info.path))))
                continue;
            if (within && !within.some((node) => node.contains(record.element)))
                continue;
            // A Retry or Keep mine queued behind it shows its own value, and wins.
            if (active?.record === record || session.committedValue(key, info.path))
                continue;
            render(record, valueAtPath(payload, info.path), true);
            showField(record, session.slot(key, info.path).state);
        }
    }
    // The page's side of a panel write (#98). The rules, and what may run after `destroy()`, are panel-write-core.ts's:
    // it asks for nothing here but `repaint` and `dropFailed` then, and `repaint` writes only content.
    const panelWrites = createPanelWrites({
        client,
        session,
        page: (key) => ({
            loaded: session.documents.has(key),
            lists: lists.filter((list) => list.info.key === key).map((list) => list.info.path),
            ...(active && !active.closed ? { open: active.record.info } : {}),
            ...(opening?.ticket === openTicket ? { opening: opening.record.info } : {}),
        }),
        commitOpen() {
            const focused = document.activeElement;
            closeActive(false, true);
            // A widget that commits hands focus to its field: it stays in the panel instead (it had left the widget).
            if (focused instanceof HTMLElement && focused !== document.body && focused.isConnected) {
                if (document.activeElement !== focused)
                    focused.focus({ preventScroll: true });
            }
        },
        giveUpOpening() {
            openTicket += 1;
        },
        saving: () => void toast.show(strings.saving, "saving"),
        guarded,
        dropFailed(key, paths) {
            // The landing's own toast replaces a Retry; a conflict's toast is known by its token, and goes with it.
            for (const id of session.clearFailed(key, (path) => paths.some((written) => replaces(written, path)))) {
                const shown = conflictToasts.get(id);
                conflictToasts.delete(id);
                if (shown !== undefined && !destroyed)
                    toast.hideIf(shown);
            }
        },
        repaint(what, key, paths, payload) {
            if (what === "document") {
                repaint(key, payload, false);
                return;
            }
            // The session's own write landed (another editor's version is `document`, above, and was `took`).
            readiness.dispatch({ type: "saved", key, paths: paths.flatMap((path) => writtenPaths(path, payload)) });
            noteLanded(key, paths);
            showWritten(key, paths, payload);
        },
        listsLanded(key, paths) {
            for (const path of paths)
                listLanded(key, path);
        },
        askAgain: (key) => readiness.dispatch({ type: "save", key }),
        dataOrder: settlePanelOrder,
        saved: () => void toast.show(strings.saved, "saved"),
        forgetUndo: forgetRemovals,
        toast(what, key, error) {
            const message = what === "conflict"
                ? format(strings.panelConflict, { key })
                : format(strings.saveFailed, { message: errorMessage(error, strings) });
            toast.show(message, "error");
        },
        recheck() {
            queueRecheck();
            queueMicrotask(offerPending);
            updateBar();
        },
    });
    const api = {
        documents: () => session.documents,
        document: panelWrites.document,
        writeField: panelWrites.writeField,
        writeFields: panelWrites.writeFields,
        async publish(key, publishOptions) {
            try {
                await publish(key, publishOptions?.at);
            }
            catch (error) {
                // A host panel has no sheet to show the updated diff in, so the toast leads to one.
                if (isConflict(error)) {
                    toast.show(failureText(strings.publish, key, error, strings.publishConflict), "error", [
                        { label: strings.reviewChanges, onClick: () => reviewConflict(key), variant: "primary" },
                    ]);
                }
                throw error;
            }
        },
        discard,
        unpublish,
        restoreRevision,
        async refresh() {
            // What each document was before the load: a refresh tells an open Publish sheet what moved or lost access.
            const known = new Map([...session.documents].map(([key, state]) => [
                key,
                { version: state.version, access: state.access, foreign: session.foreignVersion(key) },
            ]));
            openTicket += 1;
            closeActive(false, true);
            itemTools.undress();
            scan();
            undressed = true;
            loadError = undefined;
            try {
                await session.load([...new Set([...groupByDocument(fields).keys(), ...lists.map((list) => list.info.key)])]);
                // An open Publish sheet's rows, read off the summaries now, never waiting on a write, so `dress()` is never
                // held back (review round 5). A version this session wrote itself during the load counts as moved too: one
                // extra check at most per listed document per refresh, superseding the one before it.
                for (const key of Object.keys(readiness.state().docs)) {
                    const before = known.get(key);
                    const now = session.documents.get(key);
                    if (!before)
                        continue;
                    // Gone from the summaries, or no longer publishable: its check ends (review round 6).
                    if (!now || (before.access.publish && !now.access.publish)) {
                        readiness.dispatch({ type: "accessLost", key });
                        continue;
                    }
                    readiness.dispatch({ type: "refresh", key, moved: now.version !== before.version });
                }
                // Every marked document, listed or not, read the same way: no wait and no exception (#102, rule 11).
                for (const key of Object.keys(readiness.state().marks)) {
                    const now = session.documents.get(key);
                    if (!now)
                        readiness.dispatch({ type: "gone", key });
                    else if (!now.access.edit)
                        readiness.dispatch({ type: "editLost", key });
                    else {
                        const foreign = session.foreignVersion(key) !== known.get(key)?.foreign;
                        readiness.dispatch({ type: "refreshed", key, foreign });
                    }
                }
                // The failure is resolved; its toast goes, unless something newer has replaced it.
                if (loadFailureToast !== undefined)
                    toast.hideIf(loadFailureToast);
                loadFailureToast = undefined;
                // A document gone or no longer editable can't take what its tasks would write: running ones stop, ready ones
                // go, with a note (rule 4). A failed load drops nothing.
                const editable = [...session.documents].flatMap(([key, state]) => (state.access.edit === true ? [key] : []));
                // A value list orders only what is stored: its array is read before it is dressed (#68).
                const byValue = new Set(lists.filter((list) => list.info.keyBy === "value").map((list) => list.info.key));
                await Promise.all([...byValue]
                    .filter((key) => editable.includes(key))
                    .map((key) => session.document(key).catch(() => undefined)));
                lifecycleStep({ type: "refreshed", editable });
            }
            catch (error) {
                loadError = `${strings.loadFailed}: ${errorMessage(error, strings)}`;
                loadFailureToast = toast.show(loadError, "error", [
                    { label: strings.retry, onClick: () => void api.refresh() },
                ]);
            }
            if (destroyed)
                return;
            dress();
        },
        status: (message, kind = "info") => {
            toast.show(message, kind);
        },
    };
    scanRoot.ownerDocument.body.append(chrome);
    updateBar();
    const ready = api.refresh();
    return {
        api,
        ready,
        destroy() {
            if (destroyed)
                return;
            destroyed = true;
            dropRefreshes();
            // An open widget's own commit is kept (the rule for open widgets); then every running task is aborted and every
            // ready value dropped, writing nothing (rule 7).
            closeActive(false, true);
            // Panel writes already called go on; from here a new one is refused.
            panelWrites.destroy();
            lifecycleStep({ type: "destroy" });
            readiness.destroy();
            renderer?.destroy();
            dropGuard?.set(false);
            veils?.destroy();
            signs.destroy();
            sheet.close(false);
            toast.clearTimer();
            toast.cancelAnnounce();
            toast.endTick();
            for (const record of fields)
                record.detach?.();
            for (const list of lists)
                list.detach?.();
            itemTools.destroy();
            for (const group of groups)
                group.detach?.();
            outlines.destroy();
            for (const removal of removals)
                clearTimeout(removal.timer);
            stackRow.destroy();
            disposer.dispose();
            chrome.remove();
        },
    };
}
//# sourceMappingURL=mount.js.map