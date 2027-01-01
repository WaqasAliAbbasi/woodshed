import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import { getDefaultMusicColor } from '../theme'

export interface LoadedScore {
  osmd: OpenSheetMusicDisplay
  measureCount: number
}

/**
 * Instantiates OSMD against `container`, parses `musicXml`, and renders it.
 * `osmd.cursor` is only initialized during `render()` (it needs the
 * GraphicalMusicSheet built from layout, not just the parsed logical model
 * from `load()`), so render() is required even for callers that only need
 * the cursor/timeline and don't care about the drawn output. OSMD skips
 * render() (so there's no cursor) while `container` has no width, e.g. under
 * `display: none`.
 *
 * `signal` lets a caller abort before `render()` runs. This matters because
 * `load()` is async, and in React StrictMode's dev-mode double-effect-invoke
 * (mount, cleanup, mount again), a "stale" first call can still be
 * mid-`load()` when a second one starts against the same container. Without
 * checking the signal, the stale call's `render()` still fires after the
 * fresh one's, and OSMD's `render()` only removes its own instance's pages —
 * so both copies end up stacked in the DOM.
 */
/** `autoResize` stays off — reflow is driven explicitly by a ResizeObserver in useOSMD instead, so callers control exactly when a re-render (and the GraphicalNote churn that comes with one) happens. */
export async function loadScore(
  container: HTMLElement,
  musicXml: string,
  signal?: AbortSignal,
  zoom?: number,
  /** Runs after parsing and before the first render — e.g. to draw only some measures (see drawRange.ts), without paying for a full-score render first. */
  beforeRender?: (osmd: OpenSheetMusicDisplay) => void,
): Promise<LoadedScore> {
  const osmd = new OpenSheetMusicDisplay(container, {
    autoResize: false,
    backend: 'svg',
    drawingParameters: 'compacttight',
    // OSMD defaults to solid black for every musical element (noteheads,
    // stems, clefs, barlines, ...), which is invisible against a dark page
    // background — match whatever the app's current theme actually is.
    defaultColorMusic: getDefaultMusicColor(),
  })
  await osmd.load(musicXml)
  if (signal?.aborted) {
    throw new DOMException('loadScore aborted', 'AbortError')
  }
  if (zoom !== undefined) osmd.Zoom = zoom
  beforeRender?.(osmd)
  osmd.render()
  const measureCount = osmd.Sheet.SourceMeasures.length
  return { osmd, measureCount }
}
