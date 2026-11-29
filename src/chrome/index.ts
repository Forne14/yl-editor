// `@yl/editor/chrome`: the in-place editor island. Framework-free and DOM-only; load it for signed-in editors only,
// alongside `@yl/editor/chrome/chrome.css`. See docs/chrome.md.
export { mountEditor } from "./mount.ts";
export { createDefaultWidgets, defaultWidgets, missingWidget, openPopover, type Popover } from "./widgets.ts";
export { createContentClient, ContentRequestError, type ContentClient } from "../http/client.ts";
export { defaultStrings, type Strings } from "./strings.ts";
export {
  startMediaTask,
  type MediaTask,
  type MediaTaskEnvironment,
  type MediaTaskFailure,
  type MediaTaskOptions,
  type MediaTaskState,
} from "./media-task.ts";
export type { EditableAttrs, EditableListAttrs, EditFieldType } from "../editable.ts";
export type {
  BackgroundTask,
  BackgroundTaskState,
  DocumentState,
  DocumentSummary,
  EditorApi,
  EditorHandle,
  EditorOptions,
  ErrorCode,
  FieldInfo,
  ListOptions,
  Panel,
  StatusKind,
  Widget,
  WidgetContext,
  WidgetHandle,
  WireDocument,
  WireRevision,
} from "./types.ts";
