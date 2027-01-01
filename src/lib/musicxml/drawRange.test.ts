import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'
import { createScoreContainer } from './__fixtures__/scoreContainer'
import { buildExpectedTimeline } from './buildExpectedTimeline'
import { applyDrawRange } from './drawRange'
import { loadScore } from './loadScore'
import { getMeasureBoundingBoxes } from './measureHitTest'

const musicXml = readFileSync(resolve(__dirname, './__fixtures__/clementi-sonatina.musicxml'), 'utf-8')

function drawnMeasures(osmd: OpenSheetMusicDisplay): number[] {
  return [...new Set(getMeasureBoundingBoxes(osmd).map((b) => b.measureNumber))].sort((a, b) => a - b)
}

describe('applyDrawRange', () => {
  it('draws just the range, from the first render on', async () => {
    const range = { startMeasure: 5, endMeasure: 6 }
    const { osmd } = await loadScore(createScoreContainer(), musicXml, undefined, 1, (o) => applyDrawRange(o, range))
    expect(drawnMeasures(osmd)).toEqual([5, 6])
    expect(buildExpectedTimeline(osmd, range, 100)[0].measureNumber).toBe(5)
  })

  it('moves to another range, and back to the whole score', async () => {
    const { osmd, measureCount } = await loadScore(createScoreContainer(), musicXml)
    expect(drawnMeasures(osmd)).toHaveLength(measureCount)

    applyDrawRange(osmd, { startMeasure: 9, endMeasure: 10 })
    osmd.render()
    expect(drawnMeasures(osmd)).toEqual([9, 10])

    applyDrawRange(osmd, undefined)
    osmd.render()
    expect(drawnMeasures(osmd)).toHaveLength(measureCount)
  })
})
