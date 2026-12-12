import type { OperationByName, OperationName } from '@hollware/core'
import { WorkerEntrypoint } from 'cloudflare:workers'
import type * as z from 'zod'
import type { HollwareEnv, HollwareOpsRpc, HollwareWorker } from '../index.ts'
import { lazily } from '../lazily.ts'
import type { Handlers } from '../ops/types.ts'
import type { OpsCalls, OpsDeps } from './ops-calls.ts'

export interface LazyOpsDeps extends Omit<OpsDeps, 'handlers'> {
  readonly handlers: () => Promise<Handlers>
}

export function createOpsEntrypoint(deps: LazyOpsDeps): HollwareWorker['HollwareOps'] {
  const calls = lazily(async (): Promise<OpsCalls> => {
    const [{ opsCalls }, handlers] = await Promise.all([import('./ops-calls.ts'), deps.handlers()])
    return opsCalls({ ...deps, handlers })
  })

  return class HollwareOps extends WorkerEntrypoint<HollwareEnv> implements HollwareOpsRpc {
    ops<Name extends OperationName>(
      name: Name,
      input: z.input<OperationByName<Name>['input']>,
      options: { readonly token: string },
    ): Promise<z.output<OperationByName<Name>['output']>> {
      return calls().then((loaded) =>
        loaded.runOperation(this.env, this.ctx, name, input, options),
      ) as Promise<z.output<OperationByName<Name>['output']>>
    }

    override fetch(request: Request): Promise<Response> {
      return calls().then((loaded) => loaded.serveMcp(this.env, this.ctx, request))
    }
  }
}
