/**
 * The parts of the main panel, top to bottom: the header, the scrolling content
 * and the status bar. The downloads have a bar of controls over their title; every
 * other page has one {@link pageHeader} for both. Plain view
 * functions, so a page keeps its own Model and only shares the look.
 */
import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { button } from "../../ui/IconButton.ts";
import { icon } from "../../ui/icons.ts";
import { FOCUS } from "../../ui/tokens.ts";
import { AppRoute } from "../routes.ts";

/** A phone-sized window, where pages use their compact top bar. `styles.css` uses the same width. */
export const PHONE = "(width < 40rem)";

/** The panel's rows: top bar and view header, or the page header; content; status bar. */
export const panel = <M, R>(h: Html.H<M>, ...children: ReadonlyArray<View.Input<M, R>>) =>
  h.div.class("panel-body").children(...children);

/** Opens the navigation drawer. CSS hides it once the sidebar shows. */
const navToggle = <M>(h: Html.H<M>, openNavigation: M) =>
  h.div.class("nav-toggle").children(
    button(h, {
      kind: "icon",
      ghost: true,
      label: "Open navigation",
      icon: "menu",
      onClick: openNavigation,
      attrs: { "aria-haspopup": "dialog" },
    }),
  );

/**
 * The downloads' top bar. On a narrow screen it starts with the button that opens the
 * navigation drawer; CSS hides that button once the sidebar shows.
 */
export const topBar = <M>(
  h: Html.H<M>,
  openNavigation: M,
  ...children: ReadonlyArray<View.Input<M, never>>
) => h.header.class("top-bar").children(navToggle(h, openNavigation), ...children);

/** On a narrow screen, a settings page's way back to the list of them; the sidebar has the menu elsewhere. */
const settingsLink = <M>(h: Html.H<M>) =>
  h.a
    .class(
      `settings-link min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-700 dark:text-slate-200 pointer-coarse:min-h-11 ${FOCUS}`,
    )
    .attr("href", AppRoute.Settings.href())
    .children(icon(h, "back", { size: "size-4" }), "Settings");

/** A thin vertical rule between groups of a bar. */
export const separator = <M>(h: Html.H<M>) =>
  h.span
    .class("mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700")
    .attrs({ role: "separator", "aria-orientation": "vertical" });

/** The page's title as its `h1`, and a summary line under it. */
const titleBlock = <M>(h: Html.H<M>, title: string, summary: View.Input<M, never>) =>
  h.div
    .class("page-title min-w-0")
    .children(
      h.h1.class("truncate text-xl font-semibold tracking-tight").children(title),
      summary === null
        ? null
        : h.p
            .class("mt-0.5 truncate text-sm text-slate-500 tabular-nums dark:text-slate-400")
            .children(summary),
    );

/** What {@link pageHeader} draws. */
export interface PageHeaderOptions<M> {
  readonly openNavigation: M;
  readonly title: string;
  readonly summary?: string | null;
  /**
   * The way back: `settings`, shown where the sidebar is not; a link to
   * another page, always shown; or none.
   */
  readonly back?: "settings" | { readonly href: string; readonly label: string };
  /** The page's own buttons, at the end of the title's line. */
  readonly actions?: ReadonlyArray<View.Input<M, never>>;
}

/**
 * The header of every page but the downloads: the title, with the page's
 * buttons at the far end of its line. On a phone the way back and the buttons
 * share a line above the title.
 */
export const pageHeader = <M>(h: Html.H<M>, options: PageHeaderOptions<M>) => {
  const { back, actions = [] } = options;
  return h.header
    .class("page-header")
    .attr("data-back", typeof back === "object" ? "" : undefined)
    .children(
      h.div.class("page-nav").children(
        navToggle(h, options.openNavigation),
        back === "settings" ? settingsLink(h) : null,
        typeof back === "object"
          ? h.a
              .class(
                `inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-slate-700 dark:text-slate-200 pointer-coarse:min-h-11 ${FOCUS}`,
              )
              .attr("href", back.href)
              .children(icon(h, "back", { size: "size-4" }), back.label)
          : null,
      ),
      titleBlock(h, options.title, options.summary ?? null),
      h.div.class("page-actions").children(...actions),
    );
};

/** The downloads' title and summary, with their view options at the end. */
export const viewHeader = <M>(
  h: Html.H<M>,
  title: string,
  summary: View.Input<M, never>,
  ...aside: ReadonlyArray<View.Input<M, never>>
) =>
  h.div
    .class("view-header")
    .children(
      titleBlock(h, title, summary),
      h.div.class("ml-auto flex shrink-0 items-center gap-2").children(...aside),
    );

/** The bottom line of the panel: small and muted, left and right. */
export const statusBar = <M>(
  h: Html.H<M>,
  left: ReadonlyArray<View.Input<M, never>>,
  right: ReadonlyArray<View.Input<M, never>> = [],
) =>
  h.footer
    .class("status-bar")
    .children(
      h.p.class("flex min-w-0 items-center gap-x-3 truncate").children(...left),
      h.p.class("status-facts").children(...right),
    );

/** What {@link searchField} draws. */
export interface SearchOptions<M> {
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => M;
  /** Names the input, so a shortcut can focus it. */
  readonly ref: Renderer.Ref<HTMLInputElement>;
  /** It got the focus, or lost it. */
  readonly onFocus: (focused: boolean) => M;
}

/** The search shortcut, as `aria-keyshortcuts` names it. */
export const SEARCH_SHORTCUT = "Control+F Meta+F";

/**
 * The search field at the right of the top bar, inside a `search` landmark,
 * with its Ctrl+F shortcut shown. Filtering happens as the person types.
 */
export const searchField = <M>(h: Html.H<M>, options: SearchOptions<M>) =>
  h.search.class("search-field").children(
    h.label.class("sr-only").attr("for", h.id("search")).children(options.label),
    h.span
      .class("pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate-400")
      .children(icon(h, "search", { size: "size-4" })),
    h.input
      .ref(options.ref)
      .class("search-input")
      .attrs({
        id: h.id("search"),
        type: "search",
        placeholder: options.label,
        autocomplete: "off",
        spellcheck: "false",
        enterkeyhint: "search",
        "aria-keyshortcuts": SEARCH_SHORTCUT,
      })
      .value(options.value)
      .on("input", ({ value }) => options.onInput(value))
      .on("focus", () => options.onFocus(true))
      .on("blur", () => options.onFocus(false)),
    h.kbd.class("search-kbd").attr("aria-hidden", "true").children("Ctrl+F"),
  );
