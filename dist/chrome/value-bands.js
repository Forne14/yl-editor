/**
 * The rule. Each band is its own item's border box grown by the pad on every side, so it depends on nothing else: no
 * neighbour, no line, no axis, no card the chrome doesn't order. Its toolbar is centred on the band's top edge and starts
 * where the band does, plus the pad: at the item's own left. The outline is the list's padding box grown by the pad
 * above and below (its sides are the CSS's), so it holds every child of the list. A gap under twice the pad lets two
 * bands overlap: documented, not guarded.
 */
export function valueBands(listBox, itemBoxes, pad) {
    return {
        frame: { top: 0 - pad, height: listBox.height + 2 * pad },
        bands: itemBoxes.map(({ border, padding }) => {
            const top = border.t - pad;
            const left = border.l - pad;
            return {
                top: top - padding.t,
                bottom: padding.b - (border.b + pad),
                left: left - padding.l,
                width: border.r - border.l + 2 * pad,
                toolsAbove: padding.t - top,
                toolsLeft: left + pad - padding.l,
            };
        }),
    };
}
/**
 * The box an element's absolutely positioned children are placed in: its padding box, in `rect`'s coordinates. A block
 * box's is its client box (`clientLeft`, `clientTop`, `clientWidth`, `clientHeight`) moved in from its border box
 * (`rect`). An inline box has a client box of 0 × 0 (CSSOM), which would place its band from a padding box with no
 * height: there, and only there, it is the border box less the computed borders, which `borders` reads. A box with no
 * size (`display: none`) stays empty. Shared by every painter through `paddingBox` in lists.ts.
 */
export function paddingBoxOf(rect, client, borders) {
    const inline = client.width === 0 && client.height === 0 && (rect.width > 0 || rect.height > 0);
    if (!inline) {
        return { left: rect.left + client.left, top: rect.top + client.top, width: client.width, height: client.height };
    }
    const side = borders();
    return {
        left: rect.left + side.left,
        top: rect.top + side.top,
        width: Math.max(rect.width - side.left - side.right, 0),
        height: Math.max(rect.height - side.top - side.bottom, 0),
    };
}
//# sourceMappingURL=value-bands.js.map