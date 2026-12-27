import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createAutosave, type AutosaveStatus } from '../lib/autosave'

function setup(save: (text: string) => Promise<unknown>, delay = 5) {
  const statuses: AutosaveStatus[] = []
  return { statuses, auto: createAutosave({ save, delay, onStatus: (s) => statuses.push(s) }) }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('createAutosave', () => {
  it('saves once, with the last text, after typing stops', async () => {
    const sent: string[] = []
    const { auto } = setup(async (t) => sent.push(t))
    auto.edit('a')
    auto.edit('ab')
    await wait(30)
    assert.deepEqual(sent, ['ab'])
    assert.equal(auto.unsaved(), false)
  })

  it('never runs two saves at once, and the newest text goes last', async () => {
    const log: string[] = []
    const { auto } = setup(async (t) => {
      log.push(`start ${t}`)
      await wait(10)
      log.push(`end ${t}`)
    })
    auto.edit('old')
    const first = auto.flush()
    await wait(2)
    auto.edit('new')
    await Promise.all([first, auto.flush()])
    assert.deepEqual(log, ['start old', 'end old', 'start new', 'end new'])
  })

  it('flushing with nothing new sends nothing', async () => {
    const sent: string[] = []
    const { auto } = setup(async (t) => sent.push(t))
    await auto.flush()
    assert.deepEqual(sent, [])
  })

  it('keeps a failed save as unsaved, and sends it again on the next flush', async () => {
    let fail = true
    const { auto, statuses } = setup(async () => {
      if (fail) throw new Error('offline')
    }, 1000)
    auto.edit('text')
    await auto.flush()
    assert.equal(auto.unsaved(), true)
    fail = false
    await auto.flush()
    assert.equal(auto.unsaved(), false)
    assert.deepEqual(statuses, ['saving', 'error', 'saving', 'saved'])
  })

  it('starts with text left over from an earlier editor still to save', async () => {
    const sent: string[] = []
    const auto = createAutosave({ save: async (t) => sent.push(t), delay: 1000, onStatus: () => {}, unsaved: 'left over' })
    assert.equal(auto.unsaved(), true)
    await auto.flush()
    assert.deepEqual(sent, ['left over'])
    assert.equal(auto.unsaved(), false)
  })
})
