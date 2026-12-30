/** The Torrents page's cards: whether other people can connect, and how to use another port. */
import { Redacted } from "effect";
import type { Html } from "effect/ui/html";

import type { TorrentPort } from "../../../domain/TorrentPort.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { chip } from "../../../ui/TakeForm.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { copyable } from "../../shared/Copyable.ts";
import { PortResult } from "../components/torrentsModel.ts";

const STATE: Readonly<
  Record<TorrentPort["state"], { readonly tone: "good" | "warn"; readonly text: string }>
> = {
  free: { tone: "good", text: "Free, opens with the first torrent" },
  open: { tone: "good", text: "Open, torrents use it" },
  taken: { tone: "warn", text: "Hoard can't use it" },
};

/** What the last check came to. */
const resultNotice = <M>(h: Html.H<M>, result: PortResult, port: number) =>
  PortResult.match(result, {
    None: () => null,
    Reachable: () =>
      Notice(h, "success").children(`Port ${port} is reached from the internet, by TCP.`),
    Unreachable: () =>
      Notice(h, "warning").children(
        `The site could not connect to port ${port}. Forward it on your router, TCP and UDP, to the computer Hoard runs on, and allow it in that computer's firewall. Some providers share one address among many customers; then no port can be reached.`,
      ),
    Failed: ({ reason }) => Notice(h, "danger").children(reason),
  });

/** The port, whether Hoard can use it, and the check from outside. */
export const portCard = <M>(
  h: Html.H<M>,
  { port, state }: TorrentPort,
  options: { readonly checking: boolean; readonly result: PortResult; readonly onCheck: M },
) => {
  const headingId = h.id("port-heading");
  const hintId = h.id("check-hint");
  const { tone, text } = STATE[state];
  return h.section
    .key("port")
    .class(`${CARD} h-fit p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Incoming connections"),
      h.p
        .class(`mt-1 ${HINT}`)
        .children(
          "The people who share a torrent can connect to Hoard on this port. Without it torrents still download, only from the people Hoard can reach itself.",
        ),
      h.p.class("mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5").children(
        h.span
          .class("text-sm font-medium tabular-nums")
          .attr("data-port", "")
          .children(`Port ${port}`),
        // A space, so the two are read apart.
        " ",
        chip(h, text, tone),
      ),
      state === "taken"
        ? Notice(h, "warning", { className: "mt-3" }).children(
            "Another program on this computer has the port, or Hoard is not allowed to open it. Stop that program, or give Hoard another port.",
          )
        : null,
      h.div.class("mt-4 flex flex-wrap items-center gap-x-4 gap-y-2").children(
        button(h, {
          kind: "icon-text",
          label: "Check from the internet",
          busyLabel: "Checking…",
          icon: "test",
          busy: options.checking,
          softDisabled: state === "taken",
          onClick: options.onCheck,
          attrs: { "aria-describedby": hintId },
        }),
        h.p
          .class(`min-w-0 flex-1 basis-64 ${HINT}`)
          .attr("id", hintId)
          .children(
            "The site ifconfig.co tries to connect, and so sees this server's public address.",
          ),
      ),
      liveRegion(h, "status")
        .class("mt-3 empty:hidden")
        .children(resultNotice(h, options.result, port)),
    );
};

/** What to change for another port: a container's ports are fixed when it is made. */
export const otherPortCard = <M>(h: Html.H<M>, port: number) => {
  const headingId = h.id("other-port-heading");
  const step = (key: string, text: string, code: string, what: string) =>
    h.li
      .key(key)
      .class("space-y-1.5")
      .children(
        h.p.children(text),
        copyable(h, {
          id: h.id("code", key),
          text: Redacted.make(code),
          shown: code,
          what,
          key,
        }),
      );
  return h.section
    .key("other-port")
    .class(`${CARD} h-fit p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("text-base font-semibold").attr("id", headingId).children("Use another port"),
      h.p
        .class(`mt-1 ${HINT}`)
        .children(
          "The port can't be changed while Hoard runs: Docker opens a container's ports when it makes the container.",
        ),
      h.ol
        .class("mt-4 list-decimal space-y-4 pl-5 text-sm")
        .children(
          step(
            "env",
            "In the .env file beside compose.yaml, set the port:",
            `TORRENT_PORT=${port === 65_535 ? port - 1 : port + 1}`,
            "setting",
          ),
          step(
            "up",
            "In that folder, make the container again. Unfinished downloads go on afterwards:",
            "docker compose up -d",
            "command",
          ),
          h.li.key("router").children("Forward the new port on your router, TCP and UDP."),
        ),
      h.p
        .class(`mt-4 ${HINT}`)
        .children("Without Docker, start Hoard with TORRENT_PORT set to the new port."),
    );
};
