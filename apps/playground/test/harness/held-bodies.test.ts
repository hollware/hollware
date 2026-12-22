import { Readable } from 'node:stream'

import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'

import { createPlaygroundHarness, HOLLWARE_URL, siteFetch } from './workers.ts'

const server = createPlaygroundHarness()

beforeAll(async () => {
  await server.listen()
})

afterAll(async () => {
  await server.close()
})

async function collected() {
  for (let turn = 0; turn < 5; turn += 1) {
    globalThis.gc?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('an answer of the harness', () => {
  it('keeps its body through a garbage collection before it is read, from the server and from a Worker', async () => {
    const fromServer = await server.fetch(`${HOLLWARE_URL}/health`)
    const fromWorker = await siteFetch(server, '/no-such-page/')

    await collected()

    expect([
      typeof globalThis.gc,
      await fromServer.json(),
      fromWorker.status,
      (await fromWorker.text()).split('\n')[0],
    ]).toEqual(['function', { ok: true }, 404, '<!doctype html>'])
  })

  it('lets go of the body it never read once the answer is collected', async () => {
    const { gc } = globalThis
    if (typeof gc !== 'function') throw new Error('Run the harness with --expose-gc.')
    const body = (await server.fetch(`${HOLLWARE_URL}/health`)).body

    await expect
      .poll(
        async () => {
          gc()
          await new Promise((resolve) => setTimeout(resolve, 20))
          return Reflect.apply(Reflect.get(Readable, 'isDisturbed'), Readable, [body]) === true
        },
        { timeout: 5_000, interval: 50 },
      )
      .toBe(true)
    expect(await body?.getReader().read()).toEqual({ done: true, value: undefined })
  })
})
