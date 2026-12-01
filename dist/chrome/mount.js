// `mountEditor`: wires the scanned fields, the save queue, the bar, the toast and the sheet together.
import { diffPayloads } from "../diff.js";
import { renderRichText } from "../richtext/render.js";
import { ContentRequestError, createContentClient } from "../http/client.js";
import { Disposer, button, element, isItemKey, uniqueId, valueAtPath } from "./dom.js";
import { Badge, attach, badgeText, groupByDocument, scanFields, showState } from "./fields.js";
import { attachList, computedPixels, itemKeyOf, itemName, newItemKey, scanLists, storedIndex, } from "./lists.js";
import { attachGroup, createOutlineWatch, createWarnings, scanGroups } from "./groups.js";
import { addressExists, entryPhase, entryState, isDefaultMediaWidget, MediaRenders, positionalLists, provideDiscardBackground, provideMediaOptions, readMediaOptions, readyMedia, readyValue, shownFieldState, TaskRegistry, } from "./media-lifecycle.js";
import { checkMediaField, createMediaRenderer, createMediaWarnings, findTarget, markEmpty } from "./media-render.js";
import { DropGuard, Veils } from "./media-drop.js";
import { backgroundUploadStatus, provideDroppedFile, provideMediaServices } from "./media-widget.js";
import { describeMediaChange, foldMediaDiff, isAltMissing, mediaDiffIds, readMediaValue, sameMediaValue, } from "./media-value.js";
import { ChangesUnavailableError, Session } from "./session.js";
import { format, mergeStrings } from "./strings.js";
import { Sheet, Toast } from "./ui.js";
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
export function mountEditor(options = {}) {
    const strings = mergeStrings(options.strings);
    const base = options.base ?? "/api/content";
    const scanRoot = options.root ?? document.body;
    const widgets = { ...createDefaultWidgets(strings), ...options.widgets };
    const client = createContentClient({ base });
    const disposer = new Disposer();
    // Media (ruling 5): the package's content render and `GET media` run only for the default media widget. The
    // lifecycle's policy (option B: a background upload waits for the editor's word, rules 1-9) and its invariants are
    // at the top of media-lifecycle.ts; the wiring below keeps them:
    // - a ready value is written only by `saveReady`, which the editor's word calls (the toast's Save, the popover
    //   handing the ready task back, Save and finish), through the same `settleValue` rule as `ctx.commit`;
    // - page events only drop entries (`tasks.dropWhere`), naming them; none writes a value;
    // - every way a task leaves the pending set ends in `taskLeft`, the registry's one exit;
    // - every write of a field's state goes through `showField`, which derives it from the slot and the task;
    // - every repaint of a media field goes through `renders.show` (the renderer, its tickets, restore), and a media
    //   field never takes the text write, whichever widget is registered.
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
    /** A Publish sheet is open: no ready toast is offered behind it, and none is announced (rule 6). */
    let publishing = false;
    /** The field the floating badge was last shown for: a task change re-draws it while it shows (finding 5). */
    let badgeShown;
    /** The one ready toast (rule 2): the newest ready entry's, while it may be showing. */
    let readyToast;
    /** Numbers ready entries in the order they became ready: a deferred toast names the newest (rule 2). */
    let readySeq = 0;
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
            // A background task is marked the same way, running or ready: Save holds its value against this document.
            for (const entry of tasks.all()) {
                if (entry.key !== document.key)
                    continue;
                const slot = session.slot(entry.key, entry.path);
                if (!slot.pending && !slot.sending)
                    entry.theirs = document;
            }
        },
    }, base);
    const tasks = new TaskRegistry({ ready: onTaskReady, changed: onTaskChanged, left: taskLeft }, (entry) => ({
        phase: "failed",
        message: strings.mediaServerError,
        // A broken task has nothing left to retry: Open reopens the field, which starts afresh (finding 6).
        action: { label: strings.mediaOpen, run: () => openEntry(entry) },
    }));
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
    /** The one writer of a field's state: `base` is what its save slot would show; the slot's task may say more. */
    function showField(record, base) {
        const entry = tasks.get(record.id);
        showState(record, shownFieldState(base, entry ? entryPhase(entry) : undefined));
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
        const phase = entry ? entryPhase(entry) : undefined;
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
            if (!entry || entryPhase(entry) !== "running" || popoverOn(record.id))
                continue;
            const said = backgroundUploadStatus(entry.task, strings);
            const state = entryState(entry);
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
    function onTaskChanged(entry) {
        if (destroyed)
            return;
        const slot = session.slot(entry.key, entry.path);
        for (const record of recordsFor(slot))
            showField(record, slot.state);
        // A badge showing on the field says what its task says now (finding 5).
        if (badgeShown?.id === entry.slotId && !badge.node.hidden) {
            if (badgeShown.element.isConnected)
                showBadge(badgeShown);
            else {
                // Its field left the page (a swap, a removal): nothing is left to point at.
                hideBadge();
                badgeShown = undefined;
            }
        }
        const registered = tasks.get(entry.slotId) === entry;
        // The failure toast goes once the task runs again (Retry, Keep waiting) or is no longer the slot's.
        if (!registered || entryPhase(entry) === "running") {
            if (entry.toast !== undefined)
                toast.hideIf(entry.toast);
            entry.toast = undefined;
            entry.told = undefined;
        }
        // The ready toast goes with its entry.
        if (readyToast?.entry === entry && (!registered || !entry.ready)) {
            toast.hideIf(readyToast.token);
            readyToast = undefined;
        }
        uploadNotes?.();
        finishSync?.();
    }
    /** The one exit: every way a task leaves the pending set ends here, after the registry has synced the unload guard. */
    function taskLeft(entry, outcome) {
        if (destroyed)
            return;
        if (outcome === "gone")
            backgroundError(format(strings.mediaItemGone, { label: entry.label }));
        // A terminal event of a background task: its message once, with the action that recovers it (rule 8 too). A
        // popover on the slot shows it instead; `offerPending` tells it once the popover has gone.
        if (outcome === "failed" && !popoverOn(entry.slotId))
            tellFailed(entry);
        uploadNotes?.();
    }
    /** `done` resolved: the entry holds the value now. It waits for the editor's word (rule 2), or its popover's (1). */
    function onTaskReady(entry) {
        noteReady(entry);
        const leaving = entry.leaving === true;
        entry.leaving = false;
        if (destroyed || popoverOn(entry.slotId))
            return;
        // Rule 1: it finished as its popover handed it over, which is the editor leaving with it. Never behind a sheet
        // that has opened since (rules 5 and 6): it is a ready entry then, which the sheet lists.
        if (leaving && !sheet.isOpen) {
            leaveWith(entry);
            return;
        }
        // Behind a Publish sheet nothing is offered or announced: the sheet's note says it, and it is told once it closes.
        if (publishing)
            return;
        tellReady(entry);
    }
    /** What every ready entry gets, however it became ready: its render cached, its place in the ready order. */
    function noteReady(entry) {
        const media = readyMedia(entry.task);
        if (media)
            renderer?.remember(entry.key, media);
        readySeq += 1;
        entry.readySeq = readySeq;
    }
    /**
     * The editor left its popover with the ready value (rule 1): it is saved. When a write to its list is on its way,
     * Save writes nothing over it (rule 4): the entry stays ready and untold, and `offerPending` offers it once that
     * write settles (finding 2), unless its landing dropped it.
     */
    function leaveWith(entry) {
        void saveReady(entry);
    }
    /**
     * Any entry still `leaving` is settled before a sheet builds from the pending set (finding 1): one whose value is
     * already known is saved now; any other stops leaving, so its ready later is a ready entry the sheet lists.
     */
    function settleLeaving() {
        for (const entry of tasks.all()) {
            if (!entry.leaving)
                continue;
            entry.leaving = false;
            const known = readyValue(entry.task);
            if (!known || entry.ready)
                continue;
            noteReady(entry);
            tasks.settleReady(entry, known.value);
            leaveWith(entry);
        }
    }
    /** The ready toast's Save (rule 3): over a list write on its way it only says the list is updating (finding 7). */
    function saveFromToast(entry) {
        if (tasks.get(entry.slotId) === entry && entry.ready && listWriteOnWay(entry)) {
            toast.announce(strings.listBusy);
            return;
        }
        void saveReady(entry);
    }
    /** The ready toast for `entry` (rule 2): never over an error toast, which only announces it; one toast, the newest. */
    function tellReady(entry) {
        entry.told = "ready";
        const message = format(strings.mediaReadyToast, { label: entry.label });
        if (toast.showingError) {
            toast.announce(message);
            return;
        }
        const token = toast.show(message, "info", [
            { label: strings.mediaSave, onClick: () => saveFromToast(entry), variant: "primary" },
            { label: strings.mediaOpen, onClick: () => openEntry(entry), variant: "ghost" },
        ]);
        readyToast = { entry, token };
    }
    /** The failure toast for `entry`, once per failure (Retry resets it). */
    function tellFailed(entry) {
        const state = entryState(entry);
        if (state.phase !== "failed" || entry.told === "failed")
            return;
        entry.told = "failed";
        entry.toast = backgroundError(state.message, state.action ? [state.action] : []);
    }
    /**
     * What a popover, an opening or a Publish sheet kept back, told once it has gone (rule 2, finding 5): each failure
     * not yet told, then one ready toast for the newest ready entry not yet told; the others are marked told and stay
     * visible by their badges. Runs after the close that called it has settled (a microtask), so an entry the close let
     * go is not told.
     */
    function offerPending() {
        if (destroyed || !editing)
            return;
        for (const entry of tasks.failed())
            if (!popoverOn(entry.slotId))
                tellFailed(entry);
        if (publishing)
            return;
        const untold = tasks.holding().filter((entry) => entry.told !== "ready" && !popoverOn(entry.slotId));
        const newest = untold.reduce((best, entry) => (best === undefined || (entry.readySeq ?? 0) > (best.readySeq ?? 0) ? entry : best), undefined);
        for (const entry of untold)
            entry.told = "ready";
        if (newest)
            tellReady(newest);
    }
    /** Open (rule 3): the field's popover mounts from the ready entry; a broken one's starts afresh (finding 6). */
    function openEntry(entry) {
        if (readyToast?.entry === entry)
            toast.hideIf(readyToast.token);
        if (tasks.get(entry.slotId) !== entry)
            return;
        const record = fields.find((candidate) => candidate.id === entry.slotId && candidate.element.isConnected);
        if (record)
            void openField(record);
    }
    /**
     * The editor's word on a ready value (rule 3): the same commit rule as a widget's at this moment. The address gone
     * gives mediaItemGone; else `settleValue` (the changed check, theirs → a held conflict, else the save queue). Each
     * ends in `tasks.leave`, so in `taskLeft`. A stale call (the entry gone, or not ready) does nothing.
     */
    function saveReady(entry) {
        if (destroyed || !entry.ready || tasks.get(entry.slotId) !== entry)
            return undefined;
        // A write to its list on its way may move what its index names: its landing drops the entry with a note, a failure
        // leaves it ready for Save again (rule 4). Nothing is written over it.
        if (listWriteOnWay(entry))
            return undefined;
        // A popover on the slot would put its own value back when it closes: it goes first, settling nothing.
        if (popoverOn(entry.slotId)) {
            openTicket += 1;
            closeActive(false);
        }
        const state = session.documents.get(entry.key);
        if (!state || (state.payload !== undefined && !addressExists(state.payload, entry.path, valueAtPath))) {
            tasks.leave(entry, "gone");
            return undefined;
        }
        const slot = session.slot(entry.key, entry.path);
        const settled = settleValue(slot, entry.type, entry.initial, entry.theirs, entry.ready.value, (theirs) => showTheirsAll(slot, theirs));
        tasks.leave(entry, "committed");
        return settled;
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
        if (destroyed)
            return;
        const moved = tasks.dropWhere((entry) => entry.key === key && positionalLists(entry.path).includes(path));
        if (moved.length > 0)
            backgroundError(format(strings.mediaListChanged, { label: labelsOf(moved) }));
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
        // A broken task (rule 8) has nothing left to give: the widget starts afresh, and its failure goes with it.
        const broken = tasks.get(slot.id);
        if (broken?.broken)
            tasks.abort(broken);
        /**
         * A popover that settles lets go of the slot's task. A commit replaces it: a ready value is this one, a running
         * task is stopped. Esc stops a running task but keeps a ready value ready (rule 3).
         */
        const letGoOfTask = (committed) => {
            const entry = tasks.get(slot.id);
            if (!entry)
                return;
            if (!entry.ready)
                tasks.abort(entry);
            else if (committed)
                tasks.leave(entry, "committed");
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
                if (opened.closed) {
                    // No orphans (rule 7): nothing would own it. The slot's own task already has an owner, the registry.
                    if (tasks.get(slot.id)?.task !== task)
                        task.abort();
                    return;
                }
                if (active === opened)
                    closeActive(true);
                opened.closed = true;
                if (destroyed) {
                    // destroy() drops the slot's own task (rule 7); anything else would be an orphan.
                    if (tasks.get(slot.id)?.task !== task)
                        task.abort();
                    return;
                }
                const kept = tasks.get(slot.id);
                const entry = tasks.start({
                    slotId: slot.id,
                    key: info.key,
                    path: info.path,
                    type: info.type,
                    label: info.label ?? info.path,
                    task,
                    initial: kept?.task === task ? kept.initial : initial,
                });
                if (opened.theirs)
                    entry.theirs = opened.theirs;
                // Rule 1: a ready task handed back from its popover is the editor leaving with it, which commits it. One whose
                // `done` resolves as part of the hand-over (a media task already ready, or `done` already settled: its
                // continuation runs before this microtask) is leaving too. Bound: the flag is cleared at its first ready, or
                // by the microtask for a task that isn't ready yet.
                const known = readyValue(task);
                if (entry.ready)
                    leaveWith(entry);
                else if (known) {
                    // A media task already ready settles now, synchronously: nothing can open in between (finding 1).
                    noteReady(entry);
                    tasks.settleReady(entry, known.value);
                    leaveWith(entry);
                }
                else {
                    entry.leaving = true;
                    queueMicrotask(() => {
                        entry.leaving = false;
                    });
                }
            },
            get background() {
                return tasks.get(slot.id)?.task;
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
            const entry = tasks.get(slot.id);
            if (entry && !opened.closed)
                tasks.drop(entry);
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
        // The popover takes a ready entry over: the toast offering it goes.
        if (readyToast?.entry.slotId === slot.id)
            toast.hideIf(readyToast.token);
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
            tasks.dropWhere(() => true);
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
        const unkeyed = list.items.some((item) => item.itemKey === undefined);
        const byPosition = unkeyed ? undefined : fieldByPosition(list);
        if (unkeyed || byPosition !== undefined) {
            if (!warned.has(list.id)) {
                warned.add(list.id);
                console.warn(unkeyed
                    ? `[yl-editor] ${list.id} has no Add, Remove or Move: its items have no _key, so an edit can't be tied to an item. Give each item a _key to turn them on. See docs/chrome.md → Lists.`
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
    /** The stored array at the list's path, after the writes queued before this one. */
    async function storedItems(list) {
        const payload = (await session.document(list.info.key)).payload;
        const items = valueAtPath(payload, list.info.path);
        return Array.isArray(items) ? items : [];
    }
    /**
     * One array operation on the document's write chain. `build` sees the stored array at the moment the write goes out,
     * so an index is never stale. Resolves with the stored array after the write; null when the write landed but the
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
                const op = build(await storedItems(list));
                if (!op)
                    return;
                const document = await client.array(key, path, op, expectedVersion);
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
            return { written: false, conflict: isConflict(error) };
        }
        finally {
            const left = (listWritesOnWay.get(onWay) ?? 1) - 1;
            if (left <= 0)
                listWritesOnWay.delete(onWay);
            else
                listWritesOnWay.set(onWay, left);
            queueMicrotask(offerPending);
        }
        return after === undefined ? { written: false, conflict: false } : { written: true, stored: after };
    }
    /**
     * Move, Remove and Undo need no markup from the page: every item is keyed, so the chrome puts the items' own elements
     * in the stored order and takes out the ones no longer stored. Each item keeps a place the items hold now (or, for an
     * element Undo puts back, the place it was taken from), so markup between items stays where it is. Returns false when
     * the page can't show the stored list from what it has (the list is gone, an item has no element, or the items are
     * wrapped in markup of the host's), and the caller then asks the page.
     */
    function arrangeList(list, stored, restore) {
        if (!list.element.isConnected)
            return false;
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
        // By element: a rescan may already have made a newer record for the same list.
        lists = lists.filter((other) => other.element !== list.element && !nested.some((inner) => inner.element === other.element));
        rescanWithin([list.element]);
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
    /** After a Move, Remove or Undo: every copy shows the stored order, from its own markup or from the page. */
    async function settleCopies(id, key, stored, restores) {
        let needsPage = stored === null;
        if (stored !== null) {
            for (const copy of copiesOf(id)) {
                if (!arrangeList(copy, stored, restores?.get(copy.element)))
                    needsPage = true;
            }
        }
        if (needsPage)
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
     */
    let swapChain = Promise.resolve();
    /** Per document, how many calls are waiting for the next run; each holds a lock until that run is over. */
    const swapWanted = new Map();
    function swapLists(key) {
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
                if (!destroyed)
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
    /** How long a list's page fetch may take before the chrome gives up and offers Reload. */
    const SWAP_TIMEOUT_MS = 15000;
    /** The page as it is now, never a cached copy (it would lack the write just made); undefined when it can't be had. */
    async function fetchPage() {
        try {
            // A page that never answers frees whoever waits on it after 15 s.
            const response = await fetch(location.href, {
                credentials: "same-origin",
                cache: "no-store",
                headers: { Accept: "text/html" },
                signal: AbortSignal.timeout(SWAP_TIMEOUT_MS),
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
        const swapped = [];
        for (const [list, node] of pairs) {
            list.detach?.();
            const imported = document.importNode(node, true);
            list.element.replaceWith(imported);
            swapped.push(imported);
        }
        if (swapped.length > 0)
            rescanWithin(swapped);
    }
    async function swapOnce(keys) {
        if (!lists.some((list) => keys.has(list.info.key)))
            return;
        const page = await fetchPage();
        if (destroyed)
            return;
        // Read after the fetch: the lists on the page now.
        const { pairs, missing } = matchSwap(page, swapTargets(keys));
        if (missing)
            showListReload();
        applySwap(pairs);
    }
    /**
     * After a swap: only the swapped elements are new. Records for elements that left the page go; the new elements'
     * fields and lists are scanned and dressed. Every other field keeps its record, its state and any open widget.
     */
    function rescanWithin(nodes) {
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
        toast.announce(format(strings.itemAdded, {
            item: itemName(fresh, item, strings),
            position: fresh.items.indexOf(item) + 1,
            count: fresh.items.length,
        }));
        if (focusIsFree(fresh))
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
     * announcement and focus are the same for every route. Resolves false when nothing was written.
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
            return false;
        const fresh = copiesOf(list.id)[copy];
        const moved = itemByKey(fresh, item.itemKey);
        if (!fresh || !moved)
            return true;
        toast.announce(format(strings.itemMoved, { item: name, position: fresh.items.indexOf(moved) + 1, count: fresh.items.length }));
        if (focusIsFree(fresh))
            focusTools(moved, focusOn);
        return true;
    }
    /**
     * A drop, named in messages as Move up or Move down by where it went on the page. One that wrote nothing puts the
     * element back; when the markup it came from has gone, the list is arranged in the stored order instead (once, from
     * what the session holds, or from the page when its markup can't show that). Not while the document is locked: what
     * holds the lock arranges or swaps every copy when it is done.
     */
    async function dropItem(list, item, place, putBack) {
        const from = list.items.indexOf(item);
        const up = "before" in place || list.items.findIndex((other) => other.itemKey === place.after) < from;
        const placement = { item: itemName(list, item, strings), position: from + 1, count: list.items.length };
        const label = format(up ? strings.itemMoveUp : strings.itemMoveDown, placement);
        const written = await moveItem(list, item, place, label, "grip", putBack);
        if (written || destroyed || putBack() || locks.has(list.info.key))
            return written;
        // By element: a re-dress since the drag may have made a newer record for the same list.
        const current = lists.find((entry) => entry.element === list.element);
        if (!current?.element.isConnected)
            return written;
        const stored = valueAtPath(session.documents.get(list.info.key)?.payload, list.info.path);
        if (!Array.isArray(stored) || !arrangeList(current, stored))
            void swapLists(list.info.key);
        return written;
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
            toast.announce(format(strings.itemDuplicated, {
                item: name,
                position: fresh.items.indexOf(duplicate) + 1,
                count: fresh.items.length,
            }));
            if (focusIsFree(fresh))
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
            const stopped = tasks.dropWhere((entry) => entry.key === list.info.key && inItem(entry.path));
            dropped.push(...stopped.map((entry) => entry.path));
        });
        if (!outcome.written || !removed)
            return;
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
        showRemovalToast(entry);
        const fresh = copiesOf(list.id)[copy];
        toast.announce(format(strings.itemRemoved, { item: name, count: fresh?.items.length ?? 0 }));
        const next = fresh?.items[position] ?? fresh?.items[position - 1];
        if (!focusIsFree(fresh))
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
        const fresh = copiesOf(last.listId)[copy];
        const restored = itemByKey(fresh, itemKey);
        if (fresh && restored) {
            toast.announce(format(strings.itemRestored, {
                item: last.name,
                position: fresh.items.indexOf(restored) + 1,
                count: fresh.items.length,
            }));
            if (focusIsFree(fresh))
                focusTools(restored);
        }
        const previous = removals.at(-1);
        if (previous)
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
        settleLeaving();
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
        const { document, publishedPayload } = await session.documentForPublish(key);
        updateBar();
        if (publishedPayload === null)
            return { lines: null, payload: document.payload };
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
                : entryPhase(entry) === "failed"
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
                publishing = true;
                if (readyToast && toast.isShowing(readyToast.token)) {
                    readyToast.entry.told = undefined;
                    toast.hideIf(readyToast.token);
                    readyToast = undefined;
                }
            };
            const unwatchUploads = () => {
                if (uploadNotes === syncUploads)
                    uploadNotes = undefined;
                if (kind !== "publish")
                    return;
                publishing = false;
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
        settleLeaving();
        if (tasks.pending().length === 0) {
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
            const finish = (drop) => {
                finishSync = undefined;
                tasks.dropWhere(drop);
                sheet.close(false);
                finishDone();
            };
            // Esc and Close close the sheet: they mean Keep uploading, or keep editing.
            const keep = button(strings.mediaKeepUploading, () => sheet.close(), "primary");
            // Ruling (2026-11-29, finding 9): Stop and finish stops the running and failed uploads only. Ready values left
            // switch the sheet to Save and finish / Discard upload; with none, Done goes ahead.
            const stop = button(strings.mediaStopAndFinish, () => {
                saving = true;
                tasks.dropWhere((entry) => entry.ready === undefined);
                saving = false;
                if (tasks.holding().length > 0)
                    sync();
                else
                    finish(() => true);
            }, "danger");
            const discardAll = button(strings.mediaDiscardUpload, () => finish(() => true), "danger");
            const saveAll = button(strings.mediaSaveAndFinish, async () => {
                if (saving)
                    return;
                // A list write on its way: nothing is written over it, and the editor is told why (as the toast's Save).
                if (tasks.holding().some(listWriteOnWay)) {
                    toast.announce(strings.listBusy);
                    return;
                }
                saving = true;
                saveAll.disabled = true;
                discardAll.disabled = true;
                const entries = tasks.holding();
                const slots = entries.map((entry) => session.slot(entry.key, entry.path));
                await Promise.allSettled(entries.map((entry) => saveReady(entry)));
                saving = false;
                saveAll.disabled = false;
                discardAll.disabled = false;
                // The token: this sheet, in the same edit session, still open.
                if (destroyed || !editing || editEpoch !== epoch || finishSync !== sync)
                    return;
                // A save that didn't land (failed, or held as a conflict) is the editor's to decide: Done waits for it.
                if (slots.some((slot) => slot.state === "failed")) {
                    finishSync = undefined;
                    sheet.close(false);
                    return;
                }
                if (tasks.pending().length > 0) {
                    sync();
                    return;
                }
                finish(() => true);
            }, "primary");
            const runningText = (running) => {
                const [first] = running;
                const state = first ? entryState(first) : undefined;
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
                    listed.add(entry);
                const running = tasks.running();
                const ready = tasks.holding();
                const failed = tasks.failed().filter((entry) => listed.has(entry));
                const next = running.length > 0 ? "running" : failed.length > 0 ? "failed" : ready.length > 0 ? "ready" : undefined;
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
                    const state = entryState(entry);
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
                        const state = entryState(entry);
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
        for (const record of fields) {
            if (record.info.key !== key || session.committedValue(key, record.info.path))
                continue;
            if (active?.record === record) {
                if (!closeOpen)
                    continue;
                closeActive(false);
            }
            render(record, valueAtPath(payload, record.info.path), true);
            showField(record, "idle");
        }
        // A list's items may have come or gone with the content: only the page can draw them.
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
                throw error;
            }
        };
    }
    async function publish(key, at, review) {
        const document = await lifecycle(strings.publish, key, async () => {
            const expectedVersion = session.publishVersion(key, review);
            const known = session.documents.get(key)?.version;
            const written = await client.publish(key, { ...(at !== undefined ? { at } : {}), expectedVersion });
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
        return tasks.all().filter((entry) => entry.key === key);
    }
    /** After a successful Discard or Restore: the entries it found that are still the slot's go; returns those named. */
    function dropFound(found) {
        return tasks.dropWhere((entry) => found.includes(entry));
    }
    async function discard(key) {
        const found = entriesOf(key);
        // A failure throws past this: its entries stay as they were, running or ready, and nothing is written.
        const document = await discardNow(key);
        const stopped = dropFound(found);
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
        const stopped = dropFound(found);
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
                const lost = tasks.dropWhere((entry) => session.documents.get(entry.key)?.access.edit !== true);
                if (lost.length > 0)
                    backgroundError(format(strings.mediaCantSave, { label: labelsOf(lost) }));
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
            tasks.destroy();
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