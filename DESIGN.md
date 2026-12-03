# Design: Carbon Copy

The page is a triplicate work-order pad: white top sheet, canary yellow second sheet, pink third sheet. Every channel a customer used is one sheet of the same job.

- **Ground:** aged office paper `#eee8d8` with faint blue ruled lines in the hero. Sheets: white `#fffdf6`, canary `#f7e98f`, pink `#f4c9cd`. Each sheet has a red margin rule and a dashed header line.
- **Ink:** carbon blue-black `#171923` for text; carbon blue `#1d3d8f` for focus rings and the waiting signal.
- **One signal colour:** rubber-stamp red `#b3261e`, used for escalations, the primary button and the "ASKED 3×" stamp. Yellow marks "watch" cases.
- **Type:** Bitter (slab serif, 600-700) for headings and numbers; Courier Prime for form fields, labels and the draft reply; Source Sans 3 for body text. Fallbacks: Georgia, Courier New, Segoe UI.
- **Signature elements:** the stacked, slightly rotated hero sheets with the stamp; case cards as coloured slips; message history as sheets that drop into the stack one after another; the draft reply on ruled typewriter paper.
- **Motion:** sheets and score chips drop in with a short stagger when a case opens. Nothing else animates except the workflow pulse line. All of it stops under `prefers-reduced-motion`.
- **Layout:** asymmetric hero (copy left, sheet stack right), then a dashed-rule stats strip; the demo keeps a queue plus detail split that stacks on narrow screens.
- **Contrast:** body text `#171923` on `#eee8d8`; muted text `#4a4c5c`; red `#b3261e` on cream.
