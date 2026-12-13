const base = {
  editThisPage: "Edit this page",
  editingRegion: "Editing",
  draftsSaveAsYouGo: "drafts save as you go",
  noChanges: "No changes yet · published version unchanged until you press Publish",
  oneChange: "1 change on this page · published version unchanged until you press Publish",
  changes: "{fields} changes on this page · published version unchanged until you press Publish",
  changesAcross: "{fields} changes across {documents} documents · published version unchanged until you press Publish",
  othersNeedPublisher: "{count} other changed documents need someone with publish access.",
  othersNeedEditor: "{count} other changed documents need someone with edit access.",
  actionFailed: "{action} failed for {key}: {message}",
  actionConflict:
    "{action} did nothing: {key} has changed since this page loaded. The page now shows the latest version.",
  publishConflict:
    "{key} changed since you reviewed it, so it was not published. Review the changes and confirm again.",
  reviewChanges: "Review changes",
  bulkDone: "{action}: all {total} documents done.",
  bulkPartial: "{action}: {done} of {total} done. Not done: {keys}.",
  bulkStopped: "{action} stopped: {done} of {total} done. Not done: {keys}.",
  bulkLeftOut: "Left out, with no saved change from this session: {keys}.",
  done: "Done",
  discard: "Discard",
  publish: "Publish",
  revisions: "Revisions",
  close: "Close",
  cancel: "Cancel",
  confirm: "Confirm",
  retry: "Retry",
  saving: "Saving…",
  saved: "Draft saved",
  saveFailed: "Not saved: {message}",
  networkError: "Couldn’t reach the server",
  loadFailed: "Couldn’t load the documents on this page",
  notEditable: "Not editable: you don’t have edit access to this document",
  unknownDocument: "Not editable: the server doesn’t know this document",
  pressEnterToEdit: "Press Enter to edit",
  noWidget: "No editor registered for {type}",
  richtextFallback: "Plain text only. Register a rich text widget for formatting.",
  formatting: "Formatting for {label}",
  bold: "Bold",
  italic: "Italic",
  link: "Link",
  bulletList: "Bulleted list",
  orderedList: "Numbered list",
  heading: "Heading",
  subheading: "Subheading",
  linkAddress: "Link address",
  applyLink: "Apply",
  removeLink: "Remove link",
  linkRefused: "Use an address that starts with https://, http://, mailto:, tel: or /.",
  pasteOptions: "Paste options",
  pastedFormatted: "Pasted with formatting.",
  pastedPlain: "Pasted as plain text.",
  keepFormatting: "Keep formatting",
  plainText: "Plain text",
  pasteAnnounce: "Pasted with formatting. Press {shortcut} for paste options.",
  headingGlyph: "H{level}",
  linkPlaceholder: "https://",
  keyControl: "Ctrl",
  keyShift: "Shift",
  keyAlt: "Alt",
  keyEnter: "Enter",
  keyEscape: "Esc",
  conflict: "Someone else changed this field since you opened the page.",
  keepMine: "Keep mine (overwrite)",
  takeTheirs: "Take theirs (reload field)",
  publishTitle: "Publish these documents?",
  discardTitle: "Discard drafts for these documents?",
  nothingToPublish: "Nothing you can publish has changed this session.",
  nothingToDiscard: "Nothing you can discard has changed this session.",
  published: "Published {key}",
  discarded: "Discarded draft of {key}",
  discardedNeverPublished: "Discarded {key}. Nothing was live, so the document is gone.",
  discardDeletes:
    "Nothing is published, so discarding deletes {key} and all its revision history. This can’t be undone.",
  noRevisions: "No revisions yet.",
  revisionLine: "{action} by {actor}",
  unknownActor: "someone",
  chooseDocument: "Document",
  invalidValue: "{label} isn’t complete or valid. Finish it, or press Esc to keep the saved value.",
  invalidValueKept: "{label} wasn’t complete or valid, so it keeps the saved value.",
  addTag: "Add tag",
  removeTag: "Remove {tag}",
  tagRemoved: "Removed {tag}.",
  removeTagHint: "Press Delete to remove.",
  loadFieldFailed: "Couldn’t load this field: {message}",
  loadFieldFallback: "Couldn’t load this field, so it starts from the page’s value: {message}",
  restore: "Restore",
  restoreRevisionLabel: "Restore revision {id} into the draft",
  restoreConfirm: "Restore the {action} revision from {time}? The current draft of {key} will be replaced.",
  restored: "Restored a revision of {key} into the draft. Publish to make it live.",
  unpublish: "Unpublish",
  unpublishConfirm: "Take {key} off the live site? Its content stays as a draft.",
  unpublished: "Unpublished {key}. Its content stays as a draft.",
  schedule: "Schedule",
  publishAt: "Publish at (optional)",
  scheduleInPast:
    "That time is in the past, so it would never be scheduled. Pick a later time, or clear it to publish now.",
  scheduleIncomplete:
    "That date and time isn’t complete, so it can’t be scheduled. Finish it, or clear it to publish now.",
  scheduled: "Scheduled {key} for {time}",
  scheduledFor: "{key} scheduled for {time}",
  publishNow: "Publish now",
  loadingChanges: "Loading changes…",
  changesFailed: "Couldn’t load the changes: {message}",
  changesKeptMoving: "it kept changing while loading. Close this and open it again.",
  changesUnreadable: "the published version couldn’t be read",
  firstPublish: "Nothing is live: publishing puts this version on the site.",
  noDifferences: "No differences from the published version.",
  diffRoot: "(whole document)",
  diffAdded: "added {value}",
  diffRemoved: "removed {value}",
  diffChanged: "{before} → {after}",
  listTag: "{label} · {count} of {max}",
  listTagNoMax: "{label} · {count}",
  listAdd: "Add {noun}",
  listEmpty: "No {plural} yet.",
  listFull: "Maximum of {max} {plural}. Remove one to add another.",
  listAtMin: "At least {min} {noun} needed.",
  itemFallback: "{noun} {position}",
  itemChip: "⋯ {position} of {count}",
  itemChipOpen: "✕",
  itemToolbar: "{item}, {position} of {count}: actions",
  itemActions: "Actions for {item}, {position} of {count}",
  itemDrag: "Drag to reorder {item}, or use the move buttons",
  itemMoveUp: "Move {item} up",
  itemMoveDown: "Move {item} down",
  itemDuplicate: "Duplicate {item}",
  itemRemove: "Remove {item}",
  itemIsFirst: "{item} is already first.",
  itemIsLast: "{item} is already last.",
  itemMoved: "{item} moved to position {position} of {count}.",
  itemMoveGone: "{item} couldn't move: the saved order has changed. The page now shows the latest version.",
  itemSorted: "{item} is now at position {position} of {count}.",
  itemAdded: "{item} added at position {position} of {count}.",
  itemDuplicated: "{item} duplicated. The copy is at position {position} of {count}.",
  itemRemoved: "{item} removed. {count} left. Undo: press {shortcut}, or find the Undo button after the list.",
  itemRestored: "{item} restored at position {position} of {count}.",
  removedToast: "Removed {item}.",
  removedDroppedToast: "Removed {item}. Its unsaved change was dropped.",
  listBusy: "Updating the list…",
  undoConflict:
    "Undo did nothing: {key} has changed since this page loaded. The page now shows the latest version, so {item} can no longer be put back.",
  undo: "Undo",
  listReload: "The list changed, but this page couldn’t show it. Reload to see it.",
  reload: "Reload",
  mediaAdd: "Add image",
  mediaEmpty: "No image yet. Press Enter to add one.",
  mediaChoose: "Choose file",
  mediaDropHint: "or drop an image here, or paste one",
  mediaDropTarget: "Drop to upload",
  mediaDropHere: "Drop to upload to {label}",
  mediaAccepts: "{types} · up to {limit}",
  mediaReplace: "Replace",
  mediaRemove: "Remove image",
  mediaUploading: "{percent}%",
  mediaUploadingUnknown: "Uploading…",
  mediaFinishing: "Finishing…",
  mediaProcessing: "Processing…",
  mediaFileStatus: "{size} · {status}",
  mediaVeilStatus: "{name} · {status}",
  mediaProgressLabel: "Uploading {name}",
  mediaProcessingLabel: "Processing {name}",
  mediaFieldMessage: "{label}: {message}",
  mediaBadgeUploading: "{label} · uploading",
  mediaBadgeFailed: "{label} · upload failed",
  mediaCancelUpload: "Cancel upload",
  mediaCancelled: "Upload cancelled. Nothing was saved.",
  mediaAlt: "Alt text",
  mediaAltHelp: "Say what the image shows, for people who can’t see it.",
  mediaDecorative: "Decorative: screen readers skip it",
  mediaAltMissing: "No alt text",
  mediaAltCheck: "This alt text was written for the previous image. Is it still right?",
  mediaFileMeta: "{name} · {width} × {height}",
  mediaNoPreview: "no preview in this browser",
  mediaTooLarge: "{name} is {size}. The limit here is {limit}.",
  mediaWrongType: "{ext} isn’t supported. Use {types}.",
  mediaNetwork: "The upload stopped: couldn’t reach the server.",
  mediaBusy: "The server is busy. Trying again in {seconds} s…",
  mediaJobFailed: "The server couldn’t process {name}: {reason}",
  mediaJobFailedGeneric: "The server couldn’t process {name}.",
  mediaJobGone: "The server lost track of {name}. Upload it again.",
  mediaJobSlow: "{name} is still processing after {minutes} minutes. It may still finish.",
  mediaKeepWaiting: "Keep waiting",
  mediaChooseAnother: "Choose another file",
  mediaManyFiles: "Only the first file was used: this field takes one.",
  mediaUploadingAnnounce: "{label}: uploading {name}",
  mediaProgressAnnounce: "{label}: {percent}% uploaded",
  mediaProcessingAnnounce: "{label}: uploaded, processing on the server",
  mediaReadyAnnounce: "{label}: ready. Add alt text, then Done.",
  mediaReadyBadge: "{label} · ready to save",
  mediaReadyToast: "{label} is ready.",
  mediaSave: "Save",
  mediaOpen: "Open",
  mediaListChanged: "{label}: the list changed, so the upload wasn’t saved.",
  mediaCantSave: "{label}: this document can’t be edited any more, so the upload wasn’t saved.",
  mediaFinishTitle: "Finish editing?",
  mediaUploadsPending:
    "{count} uploads are still going: {labels}. If you finish now they stop and nothing from them is saved.",
  mediaUploadPendingOne:
    "1 upload is still going: {label} ({percent}%). If you finish now it stops and nothing from it is saved.",
  mediaUploadPendingOneUnknown:
    "1 upload is still going: {label}. If you finish now it stops and nothing from it is saved.",
  mediaKeepUploading: "Keep uploading",
  mediaStopAndFinish: "Stop and finish",
  mediaReadyPendingOne: "{label} is ready but not saved.",
  mediaReadyPending: "{count} uploads are ready but not saved: {labels}.",
  mediaSaveAndFinish: "Save and finish",
  mediaDiscardUpload: "Discard upload",
  mediaDiscardStops: "The upload for {label} will stop.",
  mediaDiscardDropsReady: "The ready upload for {label} will be dropped.",
  mediaDiscardDropsFailed: "The failed upload for {label} will be dropped.",
  mediaStoppedBy: "{action} dropped the upload for {label}.",
  mediaPublishPending: "{label} is still uploading and won’t be in this publish.",
  mediaReadyNotPublished: "{label} is ready but not saved, so it won’t be in this publish.",
  mediaPublishNoAlt: "{label} has no alt text.",
  mediaItemGone: "{label}: the item this image was for was removed, so it wasn’t saved.",
  mediaDiffValue: "{name} (was {previous})",
  mediaMissing: "The image saved here can’t be found. Choose a new one.",
  mediaRefused: "The server refused {name}: {reason}",
  mediaServerError: "The upload failed on the server. Try again.",
  mediaUnreadable: "{name} can’t be read. Choose it again.",
  mediaTooLargeNoLimit: "{name} is {size}, too large for this site.",
  mediaWrongTypeNoTypes: "{ext} isn’t supported.",
  mediaAcceptsTypes: "{types}",
  mediaAcceptsSize: "Up to {limit}",
  mediaAnyImage: "Any image",
  mediaUrlDrop: "Drop a file from your computer. Links to images can’t be uploaded.",
  mediaThisFile: "This file",
};

/** Every visible word of the chrome. Override any key with `mountEditor({ strings })`. */
export type Strings = Readonly<Record<keyof typeof base, string>>;

/**
 * Every word the chrome shows. Hosts translate or reword by passing `strings` to `mountEditor`; placeholders in
 * braces are filled by `format`.
 */
export const defaultStrings: Strings = Object.freeze(base);

/**
 * The defaults with a host's overrides on top. An override that isn't a string (`undefined` from a missing
 * translation, a number) is ignored with one console.warn per key, so the chrome never shows "undefined".
 */
export function mergeStrings(overrides: Partial<Strings> | undefined): Strings {
  const strings: Record<string, string> = { ...defaultStrings };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (typeof value === "string") strings[key] = value;
    else
      console.warn(
        `[yl-editor] strings.${key} is ${value === null ? "null" : typeof value}, not a string, so the default is used. See docs/chrome.md → Strings.`,
      );
  }
  return strings as Strings;
}

export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}

/** Which key a `{shortcut}` placeholder names. */
export type ShortcutKind = "undo" | "pasteOptions";

/** Whether the keyboard is an Apple one: shortcuts show as symbols there (⌘Z), as names elsewhere (Ctrl+Z). */
export function isApple(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform || nav.platform || "");
}

/** The key combination for this platform, in the host's words for Ctrl and Alt. */
export function shortcutFor(strings: Strings, kind: ShortcutKind, apple: boolean = isApple()): string {
  if (kind === "undo") return apple ? "⌘Z" : `${strings.keyControl}+Z`;
  return apple ? "⌥F10" : `${strings.keyAlt}+F10`;
}
