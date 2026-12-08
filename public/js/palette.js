/**
 * The colours of Tasks' lists, groups, categories and avatars: the kit's twelve, the same in
 * every module (suite/palette.js), so a list and a notebook of the
 * same job can match. What is already saved is not touched (each row carries its hex): a colour
 * that is not offered any more is still shown, first, in the picker (modals.js colorPicker).
 *
 * The server proposes the free one too, from the kit's file (server/store.js freeListColor);
 * util.js re-exports these for the page.
 */
import { KIT_COLORS } from '../suite/palette.js';

export { suggestedColor } from '../suite/palette.js';

/** The hexes offered, in the kit's order. */
export const PALETTE = KIT_COLORS.map((c) => c.hex);
