import { GROUPS, type MockCase, type MockGroup } from "./cases.ts";

/** How long an expiring link on the page works. */
const LINK_LIFE_MS = 60_000;

/** The case's address with this visit's own id and expiry time in it. */
export const addressOf = ({ path }: Pick<MockCase, "path">, now: number = Date.now()): string =>
  path.replace("{id}", crypto.randomUUID()).replace("{until}", String(now + LINK_LIFE_MS));

const escaped = (text: string): string => Bun.escapeHTML(text);

const row = (item: MockCase): string => {
  const href = escaped(addressOf(item));
  const name = escaped(item.name);
  return `<tr>
<th scope="row">${
    item.form
      ? `<form method="post" action="${href}"><button>${name}</button></form>`
      : `<a href="${href}">${name}</a>`
  }</th>
<td>${escaped(item.does)}</td>
<td>${escaped(item.expect)}</td>
</tr>`;
};

const section = (group: MockGroup, index: number, media: boolean): string => `<section>
<h2 id="group-${index}">${escaped(group.title)}</h2>
<p>${escaped(group.about)}</p>
${
  group.media && !media
    ? "<p><strong>Not available:</strong> ffmpeg was not found. Run src/scripts/fetch-tools.sh and start the mock site again.</p>"
    : `<div class="table" role="region" tabindex="0" aria-labelledby="group-${index}"><table>
<thead><tr><th scope="col">Download</th><th scope="col">What the site does</th><th scope="col">What Hoard does</th></tr></thead>
<tbody>${group.cases.map(row).join("\n")}</tbody>
</table></div>`
}
</section>`;

const STYLE = `
@font-face {
  font-family: "Inter Variable";
  font-display: swap;
  font-weight: 100 900;
  src: url("/inter.woff2") format("woff2");
}
:root {
  color-scheme: light dark;
  --line: light-dark(#e2e8f0, #1e293b);
  --quiet: light-dark(#475569, #94a3b8);
  --link: light-dark(#0369a1, #7dd3fc);
  font-family: "Inter Variable", system-ui, sans-serif;
  background: light-dark(#ffffff, #0b0f17);
  color: light-dark(#0f172a, #e2e8f0);
}
body { margin: 0; padding: 1.5rem clamp(1rem, 3vw, 2.5rem) 3rem; font-size: 0.875rem; line-height: 1.5; }
h1 { margin: 0; font-size: 1.5rem; }
h2 { margin: 0; font-size: 1.125rem; }
p { margin: 0.25rem 0 0.75rem; color: var(--quiet); text-wrap: pretty; }
main { display: grid; gap: 2rem; margin-block-start: 1.5rem; }
section { min-inline-size: 0; }
a, button { color: var(--link); }
button { border: 0; padding: 0; background: none; font: inherit; text-align: start; text-decoration: underline; cursor: pointer; }
:is(a, button, .table):focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.table { container-type: inline-size; border: 1px solid var(--line); border-radius: 0.625rem; overflow: hidden; }
table { inline-size: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { padding: 0.5rem 0.875rem; text-align: start; vertical-align: top; overflow-wrap: anywhere; }
thead th { color: var(--quiet); font-weight: 500; }
tbody tr { border-block-start: 1px solid var(--line); }
tbody th { font-weight: 550; }
thead th:first-child { inline-size: 26%; }
@container (width < 600px) {
  table, tbody, tr, th, td { display: block; }
  thead { display: none; }
  tr { padding-block: 0.5rem; }
  tbody th, td { padding-block: 0.125rem; }
  td:nth-child(2)::before { content: "Site: "; color: var(--quiet); }
  td:nth-child(3)::before { content: "Hoard: "; color: var(--quiet); }
}`;

/** The first page: every case, with links made for this visit. */
export const indexPage = (media: boolean): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<title>Mock site for Hoard</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Mock site for Hoard</h1>
<p>Click a link with Capture downloads on, right-click it for Download with Hoard, or paste its address in the dashboard. Reload this page for fresh links: some work once, or for a minute.</p>
<main>${GROUPS.map((group, index) => section(group, index, media)).join("\n")}</main>
</body>
</html>`;
