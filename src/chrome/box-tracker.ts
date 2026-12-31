// The one tracking of rendered boxes that surfaces in the chrome's root follow: the upload veils (media-drop.ts), and
// the "!" signs with the message badge (signs.ts, #102). It says when to measure again; what is measured and placed is
// its caller's.
//
// Invariants
// - It listens only while it follows something: one capture-phase `scroll` listener (a scrolling container's scroll
//   doesn't bubble) and one `resize` listener on the window, and one ResizeObserver on exactly the followed boxes plus
//   the document root, whose box changes with layout above a field that is no scroll, resize or change of its own box.
//   `follow([])` lets go of all of them and of a pending frame.
// - Bound: at most one pending animation frame, however many things asked, and one `measure` call in it. `follow`
//   asks for none itself, and following the same boxes again observes nothing afresh, so a `measure` that ends in the
//   same `follow` never feeds itself.
// - Known limit: a box that moves with none of these (a host's transform, a sibling reordered at the same size) isn't
//   heard. The caller that knows of such a move calls `schedule`.
export class BoxTracker {
  private readonly followed = new Set<Element>();
  private observer: ResizeObserver | undefined;
  private frame: number | undefined;
  /** Asks for one measurement in the next frame, while anything is followed. */
  readonly schedule = (): void => {
    if (this.followed.size === 0 || this.frame !== undefined) return;
    this.frame = this.view.requestAnimationFrame(() => {
      this.frame = undefined;
      this.measure();
    });
  };

  constructor(
    private readonly measure: () => void,
    private readonly view: Window = window,
  ) {}

  /** Follows exactly `boxes`, and lets go of everything when there are none. */
  follow(boxes: Iterable<Element>): void {
    const wanted = new Set(boxes);
    if (wanted.size > 0) wanted.add(this.view.document.documentElement);
    const was = this.followed.size > 0;
    for (const box of this.followed) {
      if (wanted.has(box)) continue;
      this.observer?.unobserve(box);
      this.followed.delete(box);
    }
    for (const box of wanted) {
      if (this.followed.has(box)) continue;
      this.followed.add(box);
      this.observe(box);
    }
    if (was !== wanted.size > 0) this.listen(!was);
  }

  private observe(box: Element): void {
    const Observer = (this.view as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (!Observer) return;
    this.observer ??= new Observer(this.schedule);
    this.observer.observe(box);
  }

  private listen(on: boolean): void {
    const method = on ? "addEventListener" : "removeEventListener";
    this.view[method]("scroll", this.schedule, { capture: true, passive: true } as AddEventListenerOptions);
    this.view[method]("resize", this.schedule);
    if (on) return;
    this.observer?.disconnect();
    this.observer = undefined;
    if (this.frame !== undefined) this.view.cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }
}
