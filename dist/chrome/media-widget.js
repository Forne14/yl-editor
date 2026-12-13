// The default `media` widget: the popover that picks, uploads and describes one image (spec
// docs/specs/artefacts/2026-11-media-widget.html §2.2-2.7, §3, §8.1, §8.10, §8.13, and option B of
// docs/specs/artefacts/2026-11-media-background-save.html). DOM only, no zod: it ships to the browser. Upload, poll and
// retry policy live in media-task.ts; the background lifecycle's rules (the registry, the ready badge and toast) in
// the pure core media-core.ts, carried out by its shell in media-lifecycle.ts and mount.ts. Drop and paste on the field
// and the page, the drop guard and the veil are not this file's (part B of #3).
//
// State machine (one view at a time, worked out by `view()` from the task and the value, never stored):
// - picker: no readable value, a refusal (`notice`), or a saved id the store no longer resolves (`missing`). Drop zone
//   with Choose file, the hints line, the error under it (the missing line above it), and Cancel.
// - current: the stored value. Preview (the page image's currentSrc, else src, else the tile), Alt text, Decorative,
//   Replace, Remove image (only for a wrapper field: an <img> or <picture> field can't be emptied), Cancel, Done.
// - running: uploading, finishing, busy or processing. File row (name cut in the middle, then `{size} · {status}`),
//   progress, the busy line while a 503 waits, Alt text and Decorative (writable), Cancel upload, Done (aria-disabled).
// - failed: failed or given up, with something to retry. File row, error line, Retry or Keep waiting, Choose another
//   file, Cancel. A refusal (413, 415, invalid, 403, document gone) is not this view: it becomes the picker's `notice`
//   and the task is dropped, since nothing can retry it.
// - ready: the uploaded media. Preview from its render, `{name} · {w} × {h}`, Alt text, Decorative, Replace, Discard
//   upload (only for a ready task taken over from the background), Cancel, Done.
//
// Outcomes (each settles the context once; `settled` guards every later action and every async continuation):
// - Done or Enter in Alt text: ready → commit; current → commit unless untouched or unchanged (canonical against the
//   stored value; `ctx.unsaved` resends); running → nothing, the status is announced again.
// - Leaving (a press or focus outside, or `handle.commit()`): running or failed → `ctx.continueInBackground(task)`;
//   ready or current → as Done; picker → cancel.
// - Esc, Cancel, Cancel upload: an upload of this popover is stopped (a running one says `mediaCancelled`); one taken
//   over from the background is left to the chrome, which stops a running one and keeps a ready one ready. Writes
//   nothing.
// - Remove image commits null. Discard upload drops the background value (`discardBackground`) and stays open.
//
// Focus rules: the first focus is the view's primary control (picker: Choose file; failed: Retry or Keep waiting; the
// others: Alt text, or Decorative while it is checked). A render that would hide the focused control shows the new
// view's parts, moves focus to its primary control, and only then hides the old parts, so focus never falls to body
// (which the popover would read as leaving). Focus in a control that stays visible stays there: never out of a typed
// input. Alt text kept from the previous image is selected whenever it is focused for the first time.
//
// What it owns and gives back: the popover (in body) and everything in it, including the file input, made per popover
// and reset after every read; at most one blob URL, revoked when the file changes and in `destroy`; one subscription
// to its task, one busy countdown interval, one document `securitypolicyviolation` listener, one document `paste`
// listener (Firefox fires a paste with a popover button focused on the body: the focused popover's). `destroy` releases all of
// them and aborts an upload nobody took over (not handed to the chrome, not the chrome's own `ctx.background`). It
// writes nothing to host markup: the chrome's content render shows the committed value.
//
// Session state: `uploads` (weak, per task: the file, the draft alt, what was announced, the progress floor), so a
// reopened popover mounts from `ctx.background`; `blobPreviews`, off for the rest of the session after the first blob
// `error` or `securitypolicyviolation`. Bounds: one record per task, collected with it.
import { contextMediaOptions, discardBackground, markDefaultMediaWidget, startBackgroundMedia, } from "./media-lifecycle.js";
import { createContentClient } from "../http/client.js";
import { anchorElement, findTarget, previewSource } from "./media-render.js";
import { acceptsFile, acceptsHint, cleanText, describeTypes, fileExtLabel, fileInputAccept, formatBytes, isTooLarge, mediaLocale, readMediaHints, readMediaValue, sameMediaValue, shortName, writeMediaValue, } from "./media-value.js";
import { clipboardImage, droppedFile, hasFiles, isTextEntry } from "./media-drop.js";
import { button, element, uniqueId } from "./dom.js";
import { format } from "./strings.js";
import { fieldLabel, openChromePopover, showStatus } from "./widgets.js";
/** An enumerable symbol key, as for the chrome's other context extras, so `{ ...ctx }` passes it on. */
const SERVICES = Symbol("cms-media-services");
/** Hands the content client and render cache to the media widget mounted for `ctx`. Called by `mountEditor` only. */
export function provideMediaServices(ctx, services) {
    ctx[SERVICES] = services;
}
let fallbackClient;
/** The services `mountEditor` gave, or a client on the default base for a context built elsewhere. */
function servicesOf(ctx) {
    return ctx[SERVICES] ?? { client: (fallbackClient ??= createContentClient()) };
}
const uploads = new WeakMap();
let blobPreviews = true;
/** Lets blob previews run again: the session flag a blob error turns off. For tests. */
export function resetMediaWidgetSession() {
    blobPreviews = true;
}
const BLOB_PREVIEW_MAX_BYTES = 20_000_000;
/** Types every engine here shows as an image; anything else (HEIC, TIFF) gets the tile until the server's preview. */
const SHOWABLE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const warnedHints = new WeakSet();
/** The field's hints; a bad `data-edit-max-bytes` warns once per element. */
function hintsOf(field) {
    return readMediaHints(field, (message) => {
        if (warnedHints.has(field))
            return;
        warnedHints.add(field);
        console.warn(message);
    });
}
/** The 1-byte read probe (§8.13): a folder, a cloud placeholder or a moved file fails here, not as a network error. */
async function readable(file) {
    if (file.size === 0)
        return true;
    try {
        await file.slice(0, 1).arrayBuffer();
        return true;
    }
    catch {
        return false;
    }
}
/** The row's percent: floored, 0..99 until every byte is sent, never lower than shown before in the same send. */
function uploadPercent(upload, state) {
    if (state.phase !== "uploading")
        return null;
    const { loaded, total } = state;
    if (total === null || !Number.isFinite(total) || total <= 0)
        return null;
    const raw = Math.min(99, Math.max(0, Math.floor((loaded / total) * 100)));
    const epoch = upload.task.media.epoch;
    if (upload.floor.epoch !== epoch)
        upload.floor = { epoch, percent: 0 };
    upload.floor.percent = Math.max(upload.floor.percent, raw);
    return upload.floor.percent;
}
/** The row's status: `42%`, `Uploading…`, `Finishing…` or `Processing…`; undefined once it has settled. */
function uploadStatusText(upload, state, strings) {
    switch (state.phase) {
        case "uploading": {
            const percent = uploadPercent(upload, state);
            return percent === null ? strings.mediaUploadingUnknown : format(strings.mediaUploading, { percent });
        }
        case "finishing":
            return strings.mediaFinishing;
        case "processing":
            return strings.mediaProcessing;
        case "busy":
            return strings.mediaUploadingUnknown;
        default:
            return undefined;
    }
}
/**
 * What the veil over a field says for a background upload this widget started: `{name} · {status}` and the bar's
 * percent (null: indeterminate, as while it processes). Undefined for a task that isn't one of its uploads, or settled.
 */
export function backgroundUploadStatus(task, strings) {
    const upload = uploads.get(task);
    if (!upload)
        return undefined;
    const state = upload.task.media.state;
    const status = uploadStatusText(upload, state, strings);
    if (status === undefined)
        return undefined;
    const name = shortName(cleanText(upload.file.name) || strings.mediaThisFile);
    // The bar the popover would show: the bytes sent, else the job's own progress while it processes.
    const job = state.phase === "processing" && state.progress !== null ? Math.floor(state.progress * 100) : null;
    const percent = uploadPercent(upload, state) ?? job;
    return {
        text: format(strings.mediaVeilStatus, { name, status }),
        percent: percent === null ? null : Math.min(100, Math.max(0, percent)),
    };
}
/** An enumerable symbol key, as for the services, so `{ ...ctx }` passes it on. */
const DROPPED = Symbol("cms-media-dropped");
/** Hands the popover a file dropped or pasted on its field: it starts uploading it at mount. `mountEditor` only. */
export function provideDroppedFile(ctx, dropped) {
    ctx[DROPPED] = dropped;
}
function mountMedia(ctx, strings) {
    const label = fieldLabel(ctx);
    const locale = mediaLocale();
    const hints = hintsOf(ctx.element);
    const services = servicesOf(ctx);
    const { jobTimeoutMs } = contextMediaOptions(ctx);
    const stored = readMediaValue(ctx.value);
    const current = stored.status === "media" ? stored.media : undefined;
    const canRemove = ctx.element.localName !== "img" && ctx.element.localName !== "picture";
    const doc = ctx.element.ownerDocument;
    let settled = false;
    let handedOver = false;
    let touched = false;
    let missing = false;
    /** A refusal shown in the picker: nothing to retry. */
    let notice;
    let upload;
    /** `upload.task` is the chrome's `ctx.background`: the chrome owns it, the popover only shows it. */
    let fromBackground = false;
    let unsubscribe;
    let draft = { alt: current?.alt ?? "", decorative: current?.decorative ?? false, altFromPrevious: false };
    // ---------- The popover's parts, made once, shown and hidden by render ----------
    const anchor = anchorElement(ctx.element);
    const popover = openChromePopover(anchor instanceof HTMLElement ? anchor : ctx.element, label, {
        onLeave: () => leave(),
        keepFocus: true,
    });
    const root = popover.root;
    root.classList.add("cms-media");
    const missingNote = element("div", { class: "cms-diff", role: "alert", id: uniqueId("cms-media-missing") });
    const errorNote = element("div", { class: "cms-diff", role: "alert", id: uniqueId("cms-media-error") });
    const fileInput = element("input", {
        type: "file",
        accept: fileInputAccept(hints.accept),
        hidden: true,
        tabindex: "-1",
        "aria-hidden": "true",
    });
    const openDialog = () => fileInput.click();
    const chooseButton = button(strings.mediaChoose, openDialog, "primary");
    const dropHint = element("p", { class: "cms-media__drop-hint cms-muted" }, [strings.mediaDropHint]);
    const accepts = acceptsHint(hints, strings, locale);
    const dropZone = element("div", { class: "cms-media__drop" }, [
        chooseButton,
        dropHint,
        accepts !== undefined ? element("p", { class: "cms-muted" }, [accepts]) : null,
    ]);
    let thumb = element("span", { class: "cms-media__thumb", "aria-hidden": "true" });
    const fileName = element("p", { class: "cms-media__name" });
    const fileMeta = element("p", { class: "cms-media__meta" });
    const fileRow = element("div", { class: "cms-media__file" }, [thumb, element("div", {}, [fileName, fileMeta])]);
    const progress = element("progress", { class: "cms-progress", max: "100" });
    const busyLine = element("p", { class: "cms-media__status cms-media__status--warn" });
    const preview = element("figure", { class: "cms-media__preview" });
    const readyMeta = element("p", { class: "cms-media__meta" });
    const helpId = uniqueId("cms-media-help");
    const checkId = uniqueId("cms-media-check");
    const altInput = element("input", { class: "cms-input", type: "text", "aria-describedby": helpId });
    const altLabel = element("label", { class: "cms-field-label" }, [strings.mediaAlt, altInput]);
    const altHelp = element("p", { class: "cms-media__meta", id: helpId }, [strings.mediaAltHelp]);
    const altCheck = element("p", { class: "cms-media__status cms-media__status--warn", id: checkId }, [
        strings.mediaAltCheck,
    ]);
    const decorativeBox = element("input", { type: "checkbox", class: "cms-switch" });
    const decorativeLabel = element("label", { class: "cms-toggle" }, [decorativeBox, strings.mediaDecorative]);
    const retryButton = button(strings.retry, () => void retry(), "primary");
    const keepWaitingButton = button(strings.mediaKeepWaiting, () => upload?.task.media.keepWaiting(), "primary");
    const chooseAnotherButton = button(strings.mediaChooseAnother, openDialog);
    const replaceButton = button(strings.mediaReplace, openDialog);
    const removeButton = button(strings.mediaRemove, () => remove(), "danger");
    const discardButton = button(strings.mediaDiscardUpload, () => discardUpload(), "danger");
    const cancelUploadButton = button(strings.mediaCancelUpload, () => stop(), "danger");
    const cancelButton = button(strings.cancel, () => stop(), "ghost");
    const doneButton = button(strings.done, () => finish(), "primary");
    const actions = element("div", { class: "cms-popover__actions" }, [
        retryButton,
        keepWaitingButton,
        chooseAnotherButton,
        replaceButton,
        removeButton,
        discardButton,
        cancelUploadButton,
        cancelButton,
        doneButton,
    ]);
    root.append(missingNote, dropZone, fileRow, progress, busyLine, errorNote, preview, readyMeta, altLabel, altHelp, altCheck, decorativeLabel, actions, fileInput);
    // ---------- Reading the state ----------
    const taskState = () => upload?.task.media.state;
    function view() {
        const state = taskState();
        if (state && state.phase !== "aborted") {
            if (state.phase === "ready")
                return "ready";
            if (state.phase === "failed" || state.phase === "gave-up")
                return "failed";
            return "running";
        }
        if (notice !== undefined || missing || !current)
            return "picker";
        return "current";
    }
    const nameOf = (file) => cleanText(file.name) || strings.mediaThisFile;
    const percentNow = (state) => (upload ? uploadPercent(upload, state) : null);
    const statusText = (state) => upload ? uploadStatusText(upload, state, strings) : undefined;
    const wrongType = (file) => hints.accept
        ? format(strings.mediaWrongType, {
            ext: fileExtLabel(file, strings),
            types: describeTypes(hints.accept, strings, locale),
        })
        : format(strings.mediaWrongTypeNoTypes, { ext: fileExtLabel(file, strings) });
    const tooLarge = (file, limit) => limit !== undefined
        ? format(strings.mediaTooLarge, {
            name: nameOf(file),
            size: formatBytes(file.size, locale),
            limit: formatBytes(limit, locale),
        })
        : format(strings.mediaTooLargeNoLimit, { name: nameOf(file), size: formatBytes(file.size, locale) });
    /** What a failed or given-up task says, in the popover and in the field's toast. */
    function failureText(state, file) {
        const name = nameOf(file);
        if (state.phase === "gave-up")
            return format(strings.mediaJobSlow, { name, minutes: Math.max(1, Math.round(jobTimeoutMs / 60_000)) });
        const failure = state.failure;
        switch (failure.kind) {
            case "network":
                return strings.mediaNetwork;
            case "refused":
                if (failure.code === "too_large")
                    return tooLarge(file, failure.limit ?? hints.maxBytes);
                if (failure.code === "unsupported")
                    return wrongType(file);
                return format(strings.mediaRefused, { name, reason: cleanText(failure.message) });
            case "job-failed": {
                const reason = cleanText(failure.reason);
                return reason
                    ? format(strings.mediaJobFailed, { name, reason })
                    : format(strings.mediaJobFailedGeneric, { name });
            }
            case "job-gone":
                return format(strings.mediaJobGone, { name });
            case "forbidden":
            case "document-gone":
                return format(strings.mediaCantSave, { label });
            default:
                return strings.mediaServerError;
        }
    }
    /** Failures nothing can retry: they become the picker's notice. */
    const isRefusal = (state) => state.phase === "failed" &&
        (state.failure.kind === "refused" || state.failure.kind === "forbidden" || state.failure.kind === "document-gone");
    // ---------- Previews ----------
    const tile = () => element("p", { class: "cms-muted" }, [strings.mediaNoPreview]);
    let previewShown;
    function setPreview(src) {
        if (src === previewShown)
            return;
        previewShown = src;
        if (src === null) {
            preview.replaceChildren(tile());
            return;
        }
        const img = element("img", { alt: "", src });
        // Broken is decided by the error event or a decode() rejection, never by naturalWidth.
        const broken = () => {
            if (preview.contains(img))
                preview.replaceChildren(tile());
        };
        img.addEventListener("error", broken);
        preview.replaceChildren(img);
        if (typeof img.decode === "function")
            img.decode().catch(broken);
    }
    let thumbFor;
    let thumbUrl;
    const plainThumb = () => element("span", { class: "cms-media__thumb", "aria-hidden": "true" });
    function placeThumb(next) {
        thumb.replaceWith(next);
        thumb = next;
    }
    function revokeThumb() {
        if (thumbUrl !== undefined)
            URL.revokeObjectURL(thumbUrl);
        thumbUrl = undefined;
    }
    function setThumb() {
        const file = upload?.file;
        const wanted = file !== undefined &&
            blobPreviews &&
            file.size <= BLOB_PREVIEW_MAX_BYTES &&
            SHOWABLE_TYPES.has(file.type.toLowerCase()) &&
            typeof URL.createObjectURL === "function";
        if (!wanted) {
            thumbFor = undefined;
            if (thumb instanceof HTMLImageElement)
                placeThumb(plainThumb());
            revokeThumb();
            return;
        }
        if (thumbFor === upload && thumb instanceof HTMLImageElement)
            return;
        revokeThumb();
        thumbFor = upload;
        thumbUrl = URL.createObjectURL(file);
        const img = element("img", { class: "cms-media__thumb", alt: "", src: thumbUrl });
        img.addEventListener("error", () => {
            // The first blob error stops blob previews for the session (a CSP without img-src blob:, say).
            blobPreviews = false;
            setThumb();
        });
        placeThumb(img);
        if (typeof img.decode === "function")
            img.decode().catch(() => {
                if (thumb === img)
                    placeThumb(plainThumb());
            });
    }
    const handleViolation = (event) => {
        const blocked = String(event.blockedURI ?? "");
        if (!blocked.startsWith("blob"))
            return;
        blobPreviews = false;
        setThumb();
    };
    doc.addEventListener("securitypolicyviolation", handleViolation);
    // ---------- Render ----------
    let busyTimer;
    let busySeen;
    let busyUntil = 0;
    let selectOnFocus = false;
    function primary(shown) {
        if (shown === "picker")
            return chooseButton;
        if (shown === "failed")
            return taskState()?.phase === "gave-up" ? keepWaitingButton : retryButton;
        return draft.decorative ? decorativeBox : altInput;
    }
    function focusPrimary() {
        const target = primary(view());
        target.focus();
        if (target === altInput && draft.altFromPrevious && selectOnFocus) {
            selectOnFocus = false;
            altInput.select();
        }
    }
    function setError(node, text) {
        const now = node.firstElementChild?.textContent;
        if (text === undefined) {
            if (now !== undefined)
                node.replaceChildren();
            return;
        }
        if (now !== text)
            node.replaceChildren(element("p", { class: "cms-error" }, [text]));
    }
    function render() {
        if (settled)
            return;
        const shown = view();
        const state = taskState();
        const failed = shown === "failed" && state && (state.phase === "failed" || state.phase === "gave-up") ? state : undefined;
        const withAlt = shown === "current" || shown === "running" || shown === "ready";
        const errorText = shown === "picker" ? notice : failed && upload ? failureText(failed, upload.file) : undefined;
        const parts = [
            [missingNote, shown === "picker" && missing && notice === undefined],
            [dropZone, shown === "picker"],
            [fileRow, shown === "running" || shown === "failed"],
            [progress, shown === "running"],
            [busyLine, shown === "running" && state?.phase === "busy"],
            [errorNote, errorText !== undefined],
            [preview, shown === "current" || shown === "ready"],
            [readyMeta, shown === "ready"],
            [altLabel, withAlt],
            [altHelp, withAlt],
            [altCheck, withAlt && draft.altFromPrevious && !draft.decorative],
            [decorativeLabel, withAlt],
            [retryButton, failed?.phase === "failed"],
            [keepWaitingButton, failed?.phase === "gave-up"],
            [chooseAnotherButton, shown === "failed"],
            [replaceButton, shown === "current" || shown === "ready"],
            [removeButton, shown === "current" && canRemove],
            [discardButton, shown === "ready" && fromBackground],
            [cancelUploadButton, shown === "running"],
            [cancelButton, shown !== "running"],
            [doneButton, withAlt],
        ];
        setError(missingNote, shown === "picker" && missing && notice === undefined ? strings.mediaMissing : undefined);
        setError(errorNote, errorText);
        if (upload && (shown === "running" || shown === "failed")) {
            fileName.textContent = shortName(nameOf(upload.file));
            const size = formatBytes(upload.file.size, locale);
            const status = shown === "running" && state ? statusText(state) : undefined;
            fileMeta.textContent = status !== undefined ? format(strings.mediaFileStatus, { size, status }) : size;
            const progressLabel = state?.phase === "processing" ? strings.mediaProcessingLabel : strings.mediaProgressLabel;
            progress.setAttribute("aria-label", format(progressLabel, { name: nameOf(upload.file) }));
            const percent = state ? percentNow(state) : null;
            const job = state?.phase === "processing" && state.progress !== null ? Math.floor(state.progress * 100) : null;
            const value = percent ?? job;
            if (value === null)
                progress.removeAttribute("value");
            else
                progress.setAttribute("value", String(Math.min(100, Math.max(0, value))));
            setThumb();
        }
        if (state?.phase === "busy") {
            if (busySeen !== state) {
                busySeen = state;
                busyUntil = Date.now() + state.retryInMs;
            }
            const seconds = Math.max(1, Math.ceil((busyUntil - Date.now()) / 1000));
            busyLine.textContent = format(strings.mediaBusy, { seconds });
            busyTimer ??= setInterval(render, 1000);
        }
        else if (busyTimer !== undefined) {
            clearInterval(busyTimer);
            busyTimer = undefined;
        }
        if (shown === "current")
            setPreview(previewSource(findTarget(ctx.element)));
        if (shown === "ready" && state?.phase === "ready" && upload) {
            const { render: media } = state.media;
            setPreview(media.src);
            readyMeta.textContent = format(strings.mediaFileMeta, {
                name: nameOf(upload.file),
                width: media.width,
                height: media.height,
            });
        }
        altInput.disabled = draft.decorative;
        decorativeBox.checked = draft.decorative;
        altInput.setAttribute("aria-describedby", draft.altFromPrevious && !draft.decorative ? `${helpId} ${checkId}` : helpId);
        if (shown === "running")
            doneButton.setAttribute("aria-disabled", "true");
        else
            doneButton.removeAttribute("aria-disabled");
        const described = errorText !== undefined ? errorNote.id : missing && shown === "picker" ? missingNote.id : null;
        if (described)
            root.setAttribute("aria-describedby", described);
        else
            root.removeAttribute("aria-describedby");
        // Show the new parts, move focus off a part about to go, then hide the old ones (§8.10).
        const active = doc.activeElement;
        for (const [node, on] of parts)
            if (on)
                node.hidden = false;
        const losing = active !== null && root.contains(active) && parts.some(([node, on]) => !on && node.contains(active));
        // Safari doesn't focus a button on a click, so a press on Replace or Choose file leaves focus on body while the
        // popover stays open: the state change takes it to the new view's control as well.
        const lost = active === null || active === doc.body || active === doc.documentElement;
        if (losing || lost)
            focusPrimary();
        for (const [node, on] of parts)
            if (!on)
                node.hidden = true;
    }
    // ---------- The task ----------
    function announceFor(state) {
        if (!upload)
            return;
        const record = upload;
        const once = (key, message) => {
            if (record.announced.has(key))
                return;
            record.announced.add(key);
            ctx.announce(message);
        };
        if (state.phase === "uploading") {
            once("start", format(strings.mediaUploadingAnnounce, { label, name: nameOf(record.file) }));
            const percent = percentNow(state) ?? 0;
            // The highest step crossed is told; the ones it jumped over are counted as told.
            const steps = [25, 50, 75].filter((step) => percent >= step);
            const top = steps.at(-1);
            if (top !== undefined && !record.announced.has(`p${top}`)) {
                for (const step of steps)
                    if (step !== top)
                        record.announced.add(`p${step}`);
                once(`p${top}`, format(strings.mediaProgressAnnounce, { label, percent: top }));
            }
        }
        else if (state.phase === "processing")
            once("processing", format(strings.mediaProcessingAnnounce, { label }));
        else if (state.phase === "ready") {
            if (!record.announced.has("remembered")) {
                record.announced.add("remembered");
                services.remember?.(state.media);
            }
            once("ready", format(strings.mediaReadyAnnounce, { label }));
        }
    }
    function onTaskChange() {
        if (settled || !upload)
            return;
        const state = upload.task.media.state;
        if (state.phase === "aborted") {
            releaseTask();
            render();
            return;
        }
        if (isRefusal(state) && state.phase === "failed") {
            notice = failureText(state, upload.file);
            const dead = upload.task;
            releaseTask();
            dead.abort();
            render();
            return;
        }
        announceFor(state);
        render();
    }
    function adopt(record, background) {
        upload = record;
        fromBackground = background;
        unsubscribe = record.task.subscribe?.(onTaskChange);
        onTaskChange();
    }
    /** Lets go of the task without stopping it. */
    function releaseTask() {
        unsubscribe?.();
        unsubscribe = undefined;
        upload = undefined;
        fromBackground = false;
        setThumb();
    }
    /** Stops the popover's own task (a reopened background one is the chrome's) and lets go of it. */
    function dropTask() {
        const old = upload;
        const own = !fromBackground;
        releaseTask();
        // A background task replaced by a new pick: the chrome lets it go when the new one is handed over or committed.
        if (old && own)
            old.task.abort();
    }
    function refuse(message) {
        dropTask();
        notice = message;
        render();
    }
    async function beginUpload(file) {
        if (settled)
            return;
        if (!acceptsFile(hints.accept, file))
            return refuse(wrongType(file));
        if (isTooLarge(file.size, hints.maxBytes))
            return refuse(tooLarge(file, hints.maxBytes));
        if (!(await readable(file))) {
            if (!settled)
                refuse(format(strings.mediaUnreadable, { name: nameOf(file) }));
            return;
        }
        if (settled)
            return;
        dropTask();
        const previous = draft.decorative ? "" : altInput.value;
        draft = { alt: previous, decorative: false, altFromPrevious: previous.trim() !== "" };
        altInput.value = previous;
        selectOnFocus = draft.altFromPrevious;
        notice = undefined;
        missing = false;
        touched = true;
        const initialRaw = ctx.value;
        const record = {
            file,
            draft,
            announced: new Set(),
            floor: { epoch: -1, percent: 0 },
            task: undefined,
        };
        const task = startBackgroundMedia({
            client: services.client,
            field: { key: ctx.field.key, path: ctx.field.path },
            file,
            jobTimeoutMs,
            toValue: (media) => writeMediaValue({ id: media.id, alt: record.draft.alt.trim(), decorative: record.draft.decorative }, initialRaw),
            // Told outside the popover (the field's toast, the Finish sheet), so it names the field.
            failure: (state) => ({
                message: format(strings.mediaFieldMessage, { label, message: failureText(state, file) }),
                ...(isRefusal(state) ? {} : { action: state.phase === "gave-up" ? strings.mediaKeepWaiting : strings.retry }),
            }),
        });
        record.task = task;
        uploads.set(task, record);
        adopt(record, false);
        // Replace keeps the old alt text selected, so typing replaces it (mediaAltCheck says why it is there).
        if (doc.activeElement === altInput && draft.altFromPrevious) {
            selectOnFocus = false;
            altInput.select();
        }
    }
    async function retry() {
        const record = upload;
        if (!record)
            return;
        // Retry probes again: the file may have moved since it was picked.
        if (!(await readable(record.file))) {
            if (!settled && upload === record)
                refuse(format(strings.mediaUnreadable, { name: nameOf(record.file) }));
            return;
        }
        if (!settled && upload === record)
            record.task.media.retry();
    }
    // ---------- Outcomes ----------
    const readyValue = (media) => writeMediaValue({ id: media.id, alt: draft.alt.trim(), decorative: draft.decorative }, ctx.value);
    function commitValue(next) {
        settled = true;
        void ctx.commit(next);
    }
    function quietCancel() {
        settled = true;
        ctx.cancel();
    }
    function finish() {
        if (settled)
            return;
        const shown = view();
        const state = taskState();
        if (shown === "running") {
            if (upload && state) {
                const status = statusText(state) ?? "";
                ctx.announce(format(strings.mediaVeilStatus, { name: nameOf(upload.file), status }));
            }
            return;
        }
        if (shown === "ready" && state?.phase === "ready")
            return commitValue(readyValue(state.media));
        if (shown === "current" && current) {
            const next = writeMediaValue({ id: current.id, alt: draft.alt.trim(), decorative: draft.decorative }, ctx.value);
            if ((!touched || sameMediaValue(next, ctx.value)) && !ctx.unsaved)
                return quietCancel();
            return commitValue(next);
        }
        if (shown === "picker")
            quietCancel();
    }
    function handOver() {
        const record = upload;
        if (!record)
            return quietCancel();
        // A reopened popover edited a copy of the draft: the task's value at ready reads the record's.
        Object.assign(record.draft, draft);
        settled = true;
        handedOver = true;
        unsubscribe?.();
        unsubscribe = undefined;
        ctx.continueInBackground(record.task);
    }
    function leave() {
        if (settled)
            return;
        const shown = view();
        if (shown === "running" || shown === "failed")
            return handOver();
        if (shown === "ready" || shown === "current")
            return finish();
        quietCancel();
    }
    function stop() {
        if (settled)
            return;
        const record = upload;
        const running = view() === "running";
        settled = true;
        unsubscribe?.();
        unsubscribe = undefined;
        if (record && !fromBackground)
            record.task.abort();
        if (running)
            showStatus(ctx, strings.mediaCancelled);
        ctx.cancel();
    }
    function remove() {
        if (settled)
            return;
        commitValue(null);
    }
    function discardUpload() {
        if (settled || !fromBackground)
            return;
        const active = doc.activeElement;
        discardBackground(ctx);
        releaseTask();
        render();
        if (active === discardButton || active === null || active === doc.body)
            focusPrimary();
    }
    // ---------- Events ----------
    fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        // Reset after every read, so picking the same file again fires change.
        fileInput.value = "";
        if (file)
            void beginUpload(file);
    });
    altInput.addEventListener("input", () => {
        touched = true;
        draft.alt = altInput.value;
        draft.altFromPrevious = false;
        render();
    });
    altInput.addEventListener("keydown", (event) => {
        if (event.key !== "Enter")
            return;
        event.preventDefault();
        finish();
    });
    altInput.addEventListener("focus", () => {
        if (!selectOnFocus || !draft.altFromPrevious)
            return;
        selectOnFocus = false;
        altInput.select();
    });
    decorativeBox.addEventListener("change", () => {
        touched = true;
        draft.decorative = decorativeBox.checked;
        altInput.value = draft.decorative ? "" : draft.alt;
        render();
    });
    root.addEventListener("keydown", (event) => {
        if (event.key !== "Escape")
            return;
        event.preventDefault();
        event.stopPropagation();
        stop();
    });
    /** A paste on a popover control: an image uploads; a paste into a text input is text, whatever else it holds. */
    const onPaste = (event) => {
        if (isTextEntry(event.target) || isTextEntry(doc.activeElement))
            return;
        const file = clipboardImage(event.clipboardData);
        if (!file)
            return;
        event.preventDefault();
        void beginUpload(file);
    };
    root.addEventListener("paste", onPaste);
    // Firefox fires a paste with a button focused (Choose file, Replace) on the body, never reaching the popover: one
    // whose focused element is in this popover is its own.
    const onDocumentPaste = (event) => {
        if (event.defaultPrevented || root.contains(event.target))
            return;
        const focused = doc.activeElement;
        if (focused && root.contains(focused))
            onPaste(event);
    };
    doc.addEventListener("paste", onDocumentPaste);
    let dragDepth = 0;
    const setOver = (over) => {
        dropZone.toggleAttribute("data-over", over);
        dropHint.textContent = over ? strings.mediaDropTarget : strings.mediaDropHint;
    };
    root.addEventListener("dragenter", (event) => {
        if (!hasFiles(event.dataTransfer))
            return;
        event.preventDefault();
        dragDepth += 1;
        setOver(true);
    });
    root.addEventListener("dragover", (event) => {
        if (!hasFiles(event.dataTransfer))
            return;
        event.preventDefault();
        if (event.dataTransfer)
            event.dataTransfer.dropEffect = "copy";
        setOver(true);
    });
    root.addEventListener("dragleave", (event) => {
        if (!hasFiles(event.dataTransfer))
            return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0)
            setOver(false);
    });
    root.addEventListener("drop", (event) => {
        if (!hasFiles(event.dataTransfer))
            return;
        event.preventDefault();
        dragDepth = 0;
        setOver(false);
        // A Files drop with no File does nothing.
        const dropped = droppedFile(event.dataTransfer);
        if (dropped)
            takeDropped(dropped);
    });
    /** A file dropped or pasted: a folder can't be read; of several, the first is used, and the popover says so. */
    function takeDropped(dropped) {
        if (dropped.unreadable)
            return refuse(format(strings.mediaUnreadable, { name: nameOf(dropped.file) }));
        if (dropped.many)
            showStatus(ctx, strings.mediaManyFiles);
        void beginUpload(dropped.file);
    }
    // ---------- Start ----------
    altInput.value = draft.decorative ? "" : draft.alt;
    const background = ctx.background;
    const adopted = background ? uploads.get(background) : undefined;
    if (adopted) {
        draft = { ...adopted.draft };
        altInput.value = draft.decorative ? "" : draft.alt;
        selectOnFocus = draft.altFromPrevious;
        touched = true;
        adopt(adopted, true);
    }
    else
        render();
    // Dropped or pasted on the field: it uploads now, replacing a background task it adopted (§8.7).
    const dropped = ctx[DROPPED];
    if (dropped)
        takeDropped(dropped);
    // The preview is the page's own image; a saved id the store no longer resolves shows the picker (§8.1).
    if (current && !adopted && services.resolve)
        services.resolve([current.id]).then((found) => {
            if (settled || upload || touched || notice !== undefined || found.has(current.id))
                return;
            missing = true;
            render();
        }, () => {
            // A failed lookup (a 403, the network) says nothing about the image.
        });
    return {
        focus: focusPrimary,
        commit: leave,
        destroy() {
            const record = upload;
            unsubscribe?.();
            unsubscribe = undefined;
            // An upload nobody took over: neither handed to the chrome nor the chrome's own.
            if (record && !handedOver && !fromBackground)
                record.task.abort();
            settled = true;
            if (busyTimer !== undefined)
                clearInterval(busyTimer);
            busyTimer = undefined;
            revokeThumb();
            doc.removeEventListener("securitypolicyviolation", handleViolation);
            doc.removeEventListener("paste", onDocumentPaste);
            popover.close();
        },
    };
}
/** The package's default widget for `media` fields, marked so the chrome's content render and `GET media` run. */
export function mediaWidget(strings) {
    return markDefaultMediaWidget({ mount: (ctx) => mountMedia(ctx, strings) });
}
//# sourceMappingURL=media-widget.js.map