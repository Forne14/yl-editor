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
import { diffPayloads } from "../diff.js";
import { renderRichText } from "../richtext/render.js";
import { ContentRequestError, createContentClient } from "../http/client.js";
import { Disposer, button, element, isItemKey, uniqueId, valueAtPath } from "./dom.js";
import { Badge, attach, badgeText, groupByDocument, scanFields, showState, splitAddress, } from "./fields.js";
import { attachList, computedPixels, itemId, itemKeyOf, itemName, newItemKey, scanLists, storedIndex, } from "./lists.js";
import { attachGroup, createOutlineWatch, createWarnings, scanGroups } from "./groups.js";
import { addressExists, isDefaultMediaWidget, MediaRenders, positionalLists, provideDiscardBackground, provideMediaOptions, readMediaOptions, shownFieldState, TaskRegistry, } from "./media-lifecycle.js";
import { finishView } from "./media-core.js";
import { checkMediaField, createMediaRenderer, createMediaWarnings, findTarget, markEmpty } from "./media-render.js";
import { DropGuard, Veils } from "./media-drop.js";
import { backgroundUploadStatus, provideDroppedFile, provideMediaServices } from "./media-widget.js";
import { describeMediaChange, foldMediaDiff, isAltMissing, mediaDiffIds, readMediaValue, sameMediaValue, } from "./media-value.js";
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
    /** The field the floating badge was last shown for: a task change re-draws it while it shows (finding 5). */
    let badgeShown;
    /** The one ready toast's token (rule 2), while it may be showing: the core decides which entry it names. */
    let readyToastToken;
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
    const bar = element("div", { class: "cms-bar", role: "region", "aria-label": strings.editingRegion }, [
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
        saved(slot, value) {
            if (destroyed)
                return;
            for (const record of recordsFor(slot)) {
                record.cleared = undefined;
                if (!TEXT_TYPES.has(record.info.type))
                    render(record, value);
            }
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
    }, base);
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
        return {
            destroyed,
            editing,
            popovers,
            sheetOpen: sheet.isOpen,
            errorShowing: toast.showingError,
            busy: slots.filter(listWriteOnWay).map((entry) => entry.slotId),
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
                toast.announce(strings.listBusy);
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
     * The one writer of a field's state: `base` is what its save slot would show; the slot's task may say more. After
     * `destroy()` the markup is the host's: no state is written, whatever path asks (#68, review round 2). Most callers
     * (a save, a task, a dressing) are no list landing; a catch-up asks its own cell before it calls this (`repaint`).
     */
    function showField(record, base) {
        if (destroyed)
            return;
        const entry = tasks.get(record.id);
        showState(record, shownFieldState(base, entry ? tasks.phase(entry) : undefined));
        describeMedia(record);
        if (isMedia(record))
            queueVeils();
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
        if (findTarget(record.element).kind === "empty")
            return { said: strings.mediaEmpty, altMissing: false };
        const payload = session.documents.get(record.info.key)?.payload;
        if (payload === undefined)
            return { altMissing: false };
        const committed = session.committedValue(record.info.key, record.info.path);
        const read = readMediaValue(committed ? committed.value : valueAtPath(payload, record.info.path));
        return { altMissing: read.status === "media" && isAltMissing(read.media) };
    }
    /** The media field's aria description says empty, uploading, failed or missing alt (§8.7). */
    function describeMedia(record) {
        if (!isMedia(record) || !record.editable || record.detach === undefined)
            return;
        const note = mediaNote(record);
        const base = badgeText(record);
        record.description.textContent =
            note.said === strings.mediaEmpty
                ? `${base} · ${strings.mediaEmpty}`
                : note.said !== undefined
                    ? `${note.said} · ${strings.pressEnterToEdit}`
                    : note.altMissing
                        ? `${base} · ${strings.mediaAltMissing} · ${strings.pressEnterToEdit}`
                        : `${base} · ${strings.pressEnterToEdit}`;
    }
    /** The floating badge; a ready entry's field says it is ready to save (rule 2). */
    function showBadge(record) {
        badgeShown = record;
        badge.show(record);
        const entry = tasks.get(record.id);
        badge.node.classList.toggle("cms-badge--ready", entry?.ready !== undefined);
        if (entry?.ready)
            badge.node.textContent = format(strings.mediaReadyBadge, { label: entry.label });
        // A file dragged over a field that takes it: the badge says where it will go (§2.1).
        if (dragOver === record && takesDrop(record))
            badge.node.textContent = format(strings.mediaDropHere, { label: record.info.label ?? record.info.path });
        describeMedia(record);
        const missing = !entry && mediaNote(record).altMissing;
        altChip.hidden = !missing;
        if (missing) {
            placeAltChip(badge.node.getBoundingClientRect());
        }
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
    function hideBadge() {
        badge.hide();
        altChip.hidden = true;
    }
    // ---------- Drop, paste and the veil (§8.7): the default media widget's only (ruling 5) ----------
    /** The media field a file drag is over now, as the drop guard last said: the badge follows it. */
    let dragOver;
    /** A file dropped on `record` would upload now: editable, and not inside a list waiting for the page. */
    const takesDrop = (record) => record.editable && !isBusy(record.element);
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
                if (record)
                    showBadge(record);
                else
                    hideBadge();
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
            const entry = tasks.get(record.id);
            const task = entry ? tasks.task(entry) : undefined;
            if (!entry || !task || tasks.phase(entry) !== "running" || popoverOn(record.id))
                continue;
            const said = backgroundUploadStatus(task, strings);
            const state = tasks.stateOf(entry);
            const target = findTarget(record.element);
            const box = target.kind === "img" || target.kind === "picture"
                ? target.img
                : target.kind === "video"
                    ? target.video
                    : record.element;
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
        // A badge showing on the field says what its task says now (finding 5).
        if (badgeShown?.id === slotId && !badge.node.hidden) {
            if (badgeShown.element.isConnected)
                showBadge(badgeShown);
            else {
                // Its field left the page (a swap, a removal): nothing is left to point at.
                hideBadge();
                badgeShown = undefined;
            }
        }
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
    }
    function setEditing(next) {
        editing = next;
        bar.hidden = !next;
        enterButton.hidden = next;
        if (next) {
            for (const record of fields)
                attachRecord(record);
            for (const list of lists)
                attachListRecord(list);
            attachGroups();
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
            hideBadge();
            // Not editing: no guard, no veil (§8.7).
            syncMediaChrome();
            for (const record of fields)
                record.detach?.();
            for (const list of lists)
                list.detach?.();
            for (const group of groups)
                group.detach?.();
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
            const giveBack = markEmpty(record.element, strings.mediaAdd);
            const undress = record.detach;
            record.detach = () => {
                giveBack();
                undress?.();
            };
        }
        showField(record, session.slot(record.info.key, record.info.path).state);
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
        // Nested means inside an item of a list the chrome dresses: under a list the editor can't edit, it is top-level.
        // Worked out afresh from where it was scanned each time, as the outer list's access can change.
        if (list.insideItem) {
            const outer = list.element.parentElement?.closest("[data-edit-item]")?.closest("[data-edit-list]");
            const outerRecord = lists.find((other) => other.element === outer);
            list.nested = outerRecord !== undefined && session.documents.get(outerRecord.info.key)?.access.edit === true;
        }
        if (list.nested || session.documents.get(list.info.key)?.access.edit !== true)
            return;
        if (list.info.keyBy === "value") {
            attachValueList(list);
            return;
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
            attachList(list, strings, {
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
        attachList(list, strings, {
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
        attachList(list, strings, {
            actions: actions && payload !== undefined,
            canAdd: false,
            canUndo: false,
            add() { },
            undo() { },
            act: (item, action, pressed, focusOn) => void moveValue(list, item, action, pressed, focusOn),
            dragStart: () => !refuseBusy(list.element),
            drop: (item, place, putBack) => dropItem(list, item, place, putBack),
            orderable,
        });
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
    }
    async function swapOnce(keys) {
        // Queued behind a run that `destroy()` overtook: no page request.
        if (!may("needs-page", "page") || !lists.some((list) => keys.has(list.info.key)))
            return;
        // One budget for the whole swap: the page and the documents it brings in.
        const signal = AbortSignal.timeout(SWAP_TIMEOUT_MS);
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
        applySwap(pairs);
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
        return list?.element.contains(focused) === true;
    }
    /**
     * Opens the new item's first field, or the one the host named, for typing. A field edited in place starts with its
     * text selected, so typing replaces the new item's default rather than adding to it.
     */
    async function openFirstField(list, item) {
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
        applySwap(pairs);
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
        const name = itemName(list, item, strings);
        const label = pressed.getAttribute("aria-label") ?? action;
        const copy = copiesOf(list.id).indexOf(list);
        if (action === "up" || action === "down") {
            await moveItem(list, item, action === "up" ? -1 : 1, label, focusOn ?? action);
            return;
        }
        if (action === "duplicate") {
            const itemKey = newItemKey();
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
            places.set(each.element, { key: item.itemKey, element, parent: element.parentNode, next });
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
        if (may("written", "announce"))
            toast.announce(format(strings.itemRemoved, {
                item: name,
                count: fresh?.items.length ?? 0,
                shortcut: shortcutFor(strings, "undo"),
            }));
        const next = fresh?.items[position] ?? fresh?.items[position - 1];
        if (!may("written", "focus") || !focusIsFree(fresh))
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
            list.undoButton.hidden = !removals.some((removal) => removal.listId === list.id);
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
        // The copy the editor pressed in: focus and the announcement stay there.
        const copies = copiesOf(last.listId);
        const copy = pressedIn && copies.includes(pressedIn) ? copies.indexOf(pressedIn) : 0;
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
        const fresh = copiesOf(last.listId)[copy];
        const restored = itemByKey(fresh, itemKey);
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
    disposer.listen(scanRoot, "keydown", (event) => {
        const key = event;
        if (!editing || key.defaultPrevented || key.key.toLowerCase() !== "z" || !(key.ctrlKey || key.metaKey))
            return;
        if (key.shiftKey || key.altKey || removals.length === 0 || !(event.target instanceof Element))
            return;
        const target = event.target;
        const inList = target.closest(".cms-list");
        if (!inList || target.closest("input, textarea, select, [contenteditable]"))
            return;
        const list = lists.find((entry) => entry.element === inList);
        if (!list || !removals.some((removal) => removal.listId === list.id))
            return;
        event.preventDefault();
        void undoRemoval(list.id, undefined, list);
    });
    disposer.listen(scanRoot, "mouseover", (event) => {
        const record = fieldFrom(event);
        if (record)
            showBadge(record);
    });
    disposer.listen(scanRoot, "focusin", (event) => {
        const record = fieldFrom(event);
        if (record)
            showBadge(record);
    });
    // A media render writes right after its cms:change (unless prevented): the description follows it once it has.
    disposer.listen(scanRoot, "cms:change", (event) => {
        const record = event.target instanceof HTMLElement ? byElement.get(event.target) : undefined;
        if (record && isMedia(record))
            queueMicrotask(() => describeMedia(record));
        // Any field's render may move the page under a veil without a scroll or a resize (the frame runs after the write).
        veils?.remeasure();
    });
    disposer.listen(scanRoot, "mouseout", () => hideBadge());
    disposer.listen(scanRoot, "focusout", () => hideBadge());
    disposer.listen(document, "keydown", (event) => {
        if (event.key === "Escape" && sheet.isOpen)
            sheet.close();
    });
    disposer.listen(window, "scroll", () => hideBadge(), { passive: true });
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
            if (read.status !== "media" || !isAltMissing(read.media))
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
    /**
     * Bulk publish and discard act on touched documents the user may publish, listed before anything happens. `only`
     * lists one document instead, touched or not, after a publish of it conflicted.
     */
    function openBulk(kind, opener, only) {
        const title = kind === "publish" ? strings.publishTitle : strings.discardTitle;
        openSheet(title, (body) => {
            // Built here, not before `openSheet`: it commits the open edit first, and that save must be listed.
            const onlyState = only === undefined ? undefined : session.documents.get(only);
            const touched = only === undefined ? bulkDocuments() : onlyState ? [onlyState] : [];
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
             * Brings the rows up to date with the writes that have settled. A document listed only because its save was on
             * its way, and which that save never changed, is another editor's to publish or discard, or to lose: it goes.
             * `only` listed its document on purpose, touched or not.
             */
            const recheckRows = () => {
                syncOthers();
                const gone = [];
                for (const [key, row] of rows) {
                    const state = session.documents.get(key);
                    if (state)
                        row.count.data = ` · ${changeCount(state)}`;
                    if (only !== undefined || state?.touched === true || session.isSaving(key))
                        continue;
                    row.item.remove();
                    row.ticket += 1;
                    if (row.review)
                        session.endReview(key, row.review);
                    rows.delete(key);
                    uploadRows.delete(key);
                    gone.push(key);
                }
                syncUploads();
                if (gone.length === 0)
                    return;
                leftOut.push(...gone);
                // The note lists every document left out; the live region says only what is new.
                toast.announce(format(strings.bulkLeftOut, { keys: gone.join(", ") }));
                leftOutNote.textContent = format(strings.bulkLeftOut, { keys: leftOut.join(", ") });
                leftOutNote.hidden = false;
                if (rows.size > 0)
                    return;
                const focusWasInside = body.contains(document.activeElement);
                body.replaceChildren(nothing(), uploadsApart, leftOutNote, othersNote);
                if (focusWasInside)
                    sheet.node.querySelector("button")?.focus();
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
                const item = element("li", { "data-key": state.key }, [element("b", {}, [state.key]), count]);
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
                };
                rows.set(state.key, row);
                if (kind === "publish")
                    void review(state.key, row);
                return item;
            })));
            syncDeleteWarnings();
            syncOthers();
            body.append(uploadsApart, othersNote, leftOutNote);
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
            if (only !== undefined && kind === "publish") {
                for (const row of rows.values())
                    showNotice(row, format(strings.publishConflict, { key: only }));
            }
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
            const syncConfirm = () => {
                if (running)
                    return;
                if (!publishAt) {
                    confirm.disabled = false;
                    return;
                }
                // Setting `min`, even to the same value, empties a half-typed datetime-local in Chromium.
                const min = localInputValue(new Date());
                if (!publishAt.validity.badInput && publishAt.min !== min)
                    publishAt.min = min;
                const label = at() !== undefined ? strings.schedule : strings.publish;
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
                confirm.disabled = incomplete || past;
            };
            /** Back to a sheet that can be confirmed, after a run that left something to do. */
            const resume = () => {
                running = false;
                if (publishAt)
                    publishAt.disabled = false;
                syncConfirm();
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
                const keys = [...rows.keys()];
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
                    if (!row)
                        continue;
                    inFlight = key;
                    try {
                        if (kind === "publish")
                            await publish(key, when, row.review);
                        else
                            await discard(key);
                        row.item.remove();
                        rows.delete(key);
                        uploadRows.delete(key);
                        if (row.review)
                            session.endReview(key, row.review);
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
                if (notDone.length === 0) {
                    if (total > 1)
                        toast.show(format(strings.bulkDone, { action, total }), "saved");
                    if (isOpen)
                        sheet.close();
                    return;
                }
                const stopped = notDone.length > failed.length;
                const message = format(stopped ? strings.bulkStopped : strings.bulkPartial, {
                    action,
                    total,
                    done: total - notDone.length,
                    keys: notDone.join(", "),
                });
                if (stopped && failed.length === 0) {
                    // Nothing went wrong, but it names what didn't go out, so it mustn't hide itself.
                    toast.show(message, "info", [{ label: strings.close, onClick: () => toast.hide(), variant: "ghost" }]);
                }
                else if (total > 1) {
                    toast.show(message, "error");
                }
                if (!isOpen)
                    return;
                syncDeleteWarnings();
                await Promise.all(failed.map(({ key, error }) => {
                    const row = rows.get(key);
                    if (!row)
                        return undefined;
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
                let pressing = false;
                let afterPress;
                const release = () => {
                    window.removeEventListener("pointerup", release, true);
                    window.removeEventListener("pointercancel", release, true);
                    pressing = false;
                    const run = afterPress;
                    afterPress = undefined;
                    // After the click that this release dispatches.
                    if (run)
                        setTimeout(run, 0);
                };
                actions.addEventListener("pointerdown", () => {
                    if (pressing)
                        return;
                    pressing = true;
                    window.addEventListener("pointerup", release, true);
                    window.addEventListener("pointercancel", release, true);
                });
                publishAt.addEventListener("blur", () => {
                    if (pressing)
                        afterPress = settleLeft;
                    else
                        setTimeout(settleLeft, 0);
                });
                body.append(element("label", { class: "cms-field-label" }, [strings.publishAt, publishAt]), pastNote);
            }
            body.append(actions);
            return () => {
                isOpen = false;
                unwatchUploads();
                for (const [key, row] of rows)
                    if (row.review && key !== inFlight)
                        session.endReview(key, row.review);
            };
        }, opener);
    }
    /** After a publish outside the sheet conflicted: the sheet, on that one document's updated diff. */
    function reviewConflict(key) {
        openBulk("publish", publishButton, key);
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
        if ((await session.catchUpWithoutCurrent(key)) && !destroyed)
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
            if (written)
                repaint(key, written.payload, true);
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
    }
    /** Marks each field editable or locked from what the session knows, and dresses fields and lists while editing. */
    function dress() {
        for (const record of fields)
            dressRecord(record);
        if (editing) {
            for (const list of lists)
                attachListRecord(list);
            attachGroups();
        }
        updateBar();
        syncMediaChrome();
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
    const api = {
        documents: () => session.documents,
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
            openTicket += 1;
            closeActive(false, true);
            scan();
            loadError = undefined;
            try {
                await session.load([...new Set([...groupByDocument(fields).keys(), ...lists.map((list) => list.info.key)])]);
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
            lifecycleStep({ type: "destroy" });
            renderer?.destroy();
            dropGuard?.set(false);
            veils?.destroy();
            sheet.close(false);
            toast.clearTimer();
            toast.cancelAnnounce();
            toast.endTick();
            for (const record of fields)
                record.detach?.();
            for (const list of lists)
                list.detach?.();
            for (const group of groups)
                group.detach?.();
            outlines.destroy();
            for (const removal of removals)
                clearTimeout(removal.timer);
            disposer.dispose();
            chrome.remove();
        },
    };
}
//# sourceMappingURL=mount.js.map