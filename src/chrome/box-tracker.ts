// The one tracking of rendered boxes that the chrome's root follows: the upload veils (media-drop.ts) and the "!"
// signs with the message badge (signs.ts, #102). It says when to measure again; what is measured and placed is theirs.
import { stubbed } from "./signs.ts";

export class BoxTracker {
  constructor(
    private readonly measure: () => void,
    private readonly view: Window = window,
  ) {}

  /** Follows exactly `boxes`, and lets go of everything when there are none. */
  follow(boxes: Iterable<Element>): void {
    stubbed(boxes, this.measure, this.view);
  }

  /** Asks for one measurement in the next frame, while anything is followed. */
  readonly schedule = (): void => stubbed();
}
