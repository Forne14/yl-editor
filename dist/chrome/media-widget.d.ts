import { type ContentClient } from "../http/client.ts";
import type { WireMedia, WireMediaRender } from "../http/wire-types.ts";
import { type DroppedFile } from "./media-drop.ts";
import { type Strings } from "./strings.ts";
import type { BackgroundTask, Widget, WidgetContext } from "./types.ts";
/** What the widget needs from the editor that mounted it: the content client, and the render cache. */
export interface MediaServices {
    client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
    /** The renders of `ids` the store knows for the field's document; rejects when the request fails. */
    resolve?(ids: readonly string[]): Promise<Map<string, WireMediaRender>>;
    /** Caches a ready upload's render for the field's document. */
    remember?(media: WireMedia): void;
}
/** Hands the content client and render cache to the media widget mounted for `ctx`. Called by `mountEditor` only. */
export declare function provideMediaServices(ctx: WidgetContext, services: MediaServices): void;
/** Lets blob previews run again: both session switches, the image one and the video one (M21). For tests. */
export declare function resetMediaWidgetSession(): void;
/**
 * What the veil over a field says for a background upload this widget started: `{name} · {status}` and the bar's
 * percent (null: indeterminate, as while it processes). Undefined for a task that isn't one of its uploads, or settled.
 */
export declare function backgroundUploadStatus(task: BackgroundTask, strings: Strings): {
    text: string;
    percent: number | null;
} | undefined;
/** Hands the popover a file dropped or pasted on its field: it starts uploading it at mount. `mountEditor` only. */
export declare function provideDroppedFile(ctx: WidgetContext, dropped: DroppedFile): void;
/** The package's default widget for `media` fields, marked so the chrome's content render and `GET media` run. */
export declare function mediaWidget(strings: Strings): Widget;
//# sourceMappingURL=media-widget.d.ts.map