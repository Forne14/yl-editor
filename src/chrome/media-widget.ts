// The default `media` widget (stub: the red commit's tests fail on behaviour, not on a missing module).
import type { ContentClient } from "../http/client.ts";
import type { WireMedia, WireMediaRender } from "../http/wire-types.ts";
import type { Strings } from "./strings.ts";
import type { Widget, WidgetContext } from "./types.ts";

/** What the widget needs from the editor that mounted it: the content client, and the render cache. */
export interface MediaServices {
  client: Pick<ContentClient, "uploadMedia" | "mediaJob" | "cancelMediaJob">;
  /** The renders of `ids` the store knows for the field's document; rejects when the request fails. */
  resolve?(ids: readonly string[]): Promise<Map<string, WireMediaRender>>;
  /** Caches a ready upload's render for the field's document. */
  remember?(media: WireMedia): void;
}

export function provideMediaServices(_ctx: WidgetContext, _services: MediaServices): void {
  throw new Error("not implemented");
}

/** Lets blob previews run again: the session flag a blob error turns off. For tests. */
export function resetMediaWidgetSession(): void {
  throw new Error("not implemented");
}

export function mediaWidget(_strings: Strings): Widget {
  return {
    mount() {
      throw new Error("not implemented");
    },
  };
}
