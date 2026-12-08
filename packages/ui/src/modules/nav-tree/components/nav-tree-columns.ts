/**
 * UNIT_BOUNDARY_DESCRIPTION: the columns every line of the tree shares, so a
 * header, its rows and the lines under them stay aligned: the fold arrow, the
 * avatar, under which a row's mark sits, the text, and on the right one action
 * column, the header's ⋮ above each row's ⋯ and the "more" line's arrow. A line
 * starts with the gutter and puts the gap between its columns; a line with no
 * arrow or no avatar keeps that column empty.
 */
export const TREE_LINE = "flex items-center gap-2 px-3";
export const FOLD_COLUMN = "flex w-5 shrink-0 items-center justify-center";
export const AVATAR_COLUMN = "flex w-6 shrink-0 items-center justify-center";
export const ACTION_COLUMN = "flex w-6 shrink-0 items-center justify-center";
