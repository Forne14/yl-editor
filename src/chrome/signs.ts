// The "!" signs on fields a publish rule still wants something from (#102, rule 13).
export const stubbed = (..._args: unknown[]): never => {
  throw new Error("not implemented");
};

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface SignState {
  /** What the field shows now (`FieldRecord.shown`). */
  readonly shown: string | undefined;
  /** The badge is on this field with the host's messages. */
  readonly message: boolean;
  /** The field is in a slide its stacked list doesn't show. */
  readonly offSlide: boolean;
}

/** Whether a field wears a sign. */
export const wearsSign = (state: SignState): boolean => stubbed(state);

export interface SignLayout {
  /** The field's rendered box; undefined when it has none. */
  readonly field: Box | undefined;
  readonly size: { readonly width: number; readonly height: number };
  readonly window: { readonly width: number; readonly height: number };
  /** The item toolbars and chips showing now. */
  readonly covers: readonly Box[];
}

/** Where a field's sign goes in the window, or undefined to hide it. */
export const placeSign = (layout: SignLayout): { left: number; top: number } | undefined => stubbed(layout);

export class Signs {
  constructor(
    private readonly container: HTMLElement,
    private readonly root: HTMLElement,
    private readonly placeBadge: () => void,
    private readonly view: Window = window,
  ) {}

  /** The signs up now, by field element. */
  get shown(): ReadonlyMap<HTMLElement, HTMLElement> {
    return stubbed(this.container, this.root, this.placeBadge, this.view);
  }

  /** Puts a sign on exactly `signed`, and follows the boxes of `marked` (the signed fields and the message's). */
  sync(signed: readonly HTMLElement[], marked: readonly HTMLElement[]): void {
    stubbed(signed, marked);
  }

  remeasure(): void {
    stubbed();
  }

  destroy(): void {
    stubbed();
  }
}
