/** At most this many documents are asked about at once; the rest wait their turn. */
export const MAX_IN_FLIGHT = 4;
/** The chrome mounts in edit mode, so a fresh core is editing. */
export const initialReadiness = () => ({
    sheet: false,
    editing: true,
    docs: {},
    marks: {},
    queue: [],
    floor: 0,
});
/** Whether field path `path` is `root` or lies under it (`team` holds `team.0.name` and `team[_key=a].name`). */
export function within(path, root) {
    return path === root || path.startsWith(`${root}.`) || path.startsWith(`${root}[`);
}
/** Phases in which an answer is on its way: the row waits, and Confirm waits with it. */
const asking = (phase) => phase === "checking" || phase === "stale";
/** Starts queued requests while a place is free, oldest first. */
function pump(state, effects) {
    let running = inFlight(state);
    while (running < MAX_IN_FLIGHT && state.queue.length > 0) {
        const key = state.queue.shift();
        const doc = state.docs[key];
        if (!doc || doc.request !== "queued")
            continue;
        doc.request = "running";
        running += 1;
        effects.push({ type: "ask", key, ticket: doc.ticket });
    }
}
/** Ends the document's request: a running one is aborted, a queued one is forgotten. */
function release(state, key, effects) {
    const doc = state.docs[key];
    if (!doc)
        return;
    if (doc.request === "running")
        effects.push({ type: "abort", key, ticket: doc.ticket });
    if (doc.request === "queued")
        state.queue = state.queue.filter((queued) => queued !== key);
    doc.request = "idle";
}
/** A new ticket and a queued request, superseding whatever the document had. `pump` starts it. */
function reask(state, key, phase, effects) {
    const doc = state.docs[key];
    if (!doc)
        return;
    release(state, key, effects);
    doc.ticket += 1;
    doc.request = "queued";
    doc.phase = phase;
    state.queue.push(key);
}
/** The draft moved under an open sheet: a row that was answered, or asked, or failed asks again. */
function draftMoved(state, key, effects) {
    const doc = state.docs[key];
    if (!state.sheet || !doc || doc.phase === "none")
        return;
    reask(state, key, doc.phase === "checking" || doc.phase === "failed" ? "checking" : "stale", effects);
}
/** Drops the document's entry once it holds nothing, remembering its ticket. */
function tidy(state, key) {
    const doc = state.docs[key];
    if (!doc || doc.request !== "idle" || doc.phase !== "none")
        return;
    state.floor = Math.max(state.floor, doc.ticket);
    delete state.docs[key];
}
/** Keeps the document's marks that `keep` accepts, and draws it again when some went. */
function keepMarks(state, key, effects, keep = () => false) {
    const marks = state.marks[key];
    if (!marks)
        return;
    const kept = marks.filter(keep);
    if (kept.length === marks.length)
        return;
    if (kept.length > 0)
        state.marks[key] = kept;
    else
        delete state.marks[key];
    effects.push({ type: "redraw", key });
}
/** Whether `path` counts an item of the list at `list` by position (`team.0.photo` for `team`). */
const byPosition = (path, list) => path.startsWith(`${list}.`) && /^\d+(\.|\[|$)/.test(path.slice(list.length + 1));
function clearAnswer(doc) {
    doc.phase = "none";
    doc.issues = [];
}
/** Every request ends and every phase goes back to none: no document is left. */
function closeSheet(state, effects) {
    for (const key of Object.keys(state.docs)) {
        release(state, key, effects);
        const doc = state.docs[key];
        if (doc)
            clearAnswer(doc);
        tidy(state, key);
    }
    state.queue = [];
    state.sheet = false;
}
/** A request's answer, for the newest ticket of a running request only; `null` is a failed check. */
function land(state, key, ticket, outcome, effects) {
    const doc = state.docs[key];
    if (!doc || doc.request !== "running" || doc.ticket !== ticket)
        return;
    doc.request = "idle";
    if (outcome === "failed") {
        clearAnswer(doc);
        doc.phase = "failed";
        effects.push({ type: "announce", key, kind: "failed" });
    }
    else if (outcome.ready || outcome.issues.length === 0) {
        clearAnswer(doc);
        doc.phase = "ready";
        // Nothing is missing any more (ruled in #102, Q3).
        keepMarks(state, key, effects);
    }
    else {
        doc.phase = "notReady";
        doc.issues = outcome.issues;
        effects.push({ type: "announce", key, kind: "notReady", count: outcome.issues.length });
    }
}
export function stepReadiness(previous, event) {
    const state = structuredClone(previous);
    const effects = [];
    const doc = "key" in event ? state.docs[event.key] : undefined;
    switch (event.type) {
        case "edit":
            state.editing = true;
            break;
        case "sheetOpened": {
            closeSheet(state, effects);
            state.sheet = true;
            for (const key of new Set(event.keys)) {
                state.docs[key] ??= { phase: "none", request: "idle", ticket: state.floor, issues: [] };
                reask(state, key, "checking", effects);
            }
            break;
        }
        case "sheetClosed":
            closeSheet(state, effects);
            break;
        case "answered":
            land(state, event.key, event.ticket, event.result === null ? "failed" : event.result, effects);
            break;
        case "timedOut":
            if (doc?.request === "running" && doc.ticket === event.ticket) {
                effects.push({ type: "abort", key: event.key, ticket: doc.ticket });
                // The abort above is the request's end: `land` takes it from here as a failed answer.
                land(state, event.key, event.ticket, "failed", effects);
            }
            break;
        case "retry":
            if (state.sheet && doc?.phase === "failed")
                reask(state, event.key, "checking", effects);
            break;
        case "refused":
            if (state.sheet && doc && event.issues.length > 0) {
                release(state, event.key, effects);
                doc.ticket += 1;
                doc.phase = "notReady";
                doc.issues = event.issues;
                effects.push({ type: "announce", key: event.key, kind: "notReady", count: event.issues.length });
            }
            break;
        case "save":
        case "catchUp":
            draftMoved(state, event.key, effects);
            break;
        case "refresh":
            if (event.moved)
                draftMoved(state, event.key, effects);
            break;
        case "goTo":
            // Fields are dressed only while editing: outside it there is nothing to go to. Focused, never opened.
            if (!state.editing)
                break;
            if (event.marks.length > 0) {
                state.marks[event.key] = structuredClone(event.marks);
                effects.push({ type: "redraw", key: event.key });
            }
            else
                keepMarks(state, event.key, effects);
            effects.push({ type: "focus", key: event.key, path: event.path });
            break;
        case "saved":
            keepMarks(state, event.key, effects, ({ path }) => !event.paths.some((written) => within(path, written) || within(written, path)));
            break;
        case "listWritten":
            keepMarks(state, event.key, effects, ({ path, issue }) => !within(event.path, issue) && !byPosition(issue, event.path) && !byPosition(path, event.path));
            break;
        case "published":
        case "took":
        case "editLost":
        case "gone":
            keepMarks(state, event.key, effects);
            break;
        case "refreshed":
            if (event.foreign)
                keepMarks(state, event.key, effects);
            break;
        case "discard":
        case "restore":
            keepMarks(state, event.key, effects);
            // The draft was replaced: a row the open sheet still lists asks again, as on a catch-up, so it never sits at
            // none for Confirm to send unchecked (review round 5). With the sheet closed there is no row and nothing to ask.
            draftMoved(state, event.key, effects);
            break;
        case "accessLost":
            release(state, event.key, effects);
            if (doc)
                clearAnswer(doc);
            break;
        case "done":
        case "destroy":
            closeSheet(state, effects);
            for (const key of Object.keys(state.marks))
                keepMarks(state, key, effects);
            state.editing = false;
            break;
    }
    if ("key" in event)
        tidy(state, event.key);
    pump(state, effects);
    return { state, effects };
}
export function rowView(doc) {
    switch (doc?.phase) {
        case "checking":
            return { kind: "checking" };
        case "failed":
            return { kind: "failed" };
        case "notReady":
        case "stale":
            // A stale row with no issues was ready before the save: there is no old list to show, only the new question.
            if (doc.issues.length === 0)
                return { kind: "checking" };
            return { kind: "issues", stale: doc.phase === "stale", issues: doc.issues };
        default:
            return { kind: "none" };
    }
}
/** Documents with a running request: never more than MAX_IN_FLIGHT. */
export function inFlight(state) {
    return Object.values(state.docs).filter((doc) => doc.request === "running").length;
}
/** What Confirm does with the sheet's rows: wait for the unanswered ones, hold back the not ready, send the rest. */
export function confirmPlan(state, keys) {
    const plan = { wait: [], held: [], go: [] };
    for (const key of keys) {
        const phase = state.docs[key]?.phase ?? "none";
        if (asking(phase))
            plan.wait.push(key);
        else if (phase === "notReady")
            plan.held.push(key);
        else
            plan.go.push(key);
    }
    return plan;
}
//# sourceMappingURL=readiness-core.js.map