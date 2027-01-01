/** A realistic browser width for a rendered score. */
const PAGE_WIDTH_PX = 900

/**
 * A container in the document that OSMD will render a score into. jsdom does
 * no layout, so `offsetWidth` is always 0, and OSMD 3 skips rendering into a
 * container without a width (leaving `osmd.cursor` undefined) — so fake one.
 */
export function createScoreContainer(): HTMLDivElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  Object.defineProperty(container, 'offsetWidth', { value: PAGE_WIDTH_PX })
  return container
}
