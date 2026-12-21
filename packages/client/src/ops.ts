import type { OperationByName, OperationName } from '@hollware/core'
import type * as z from 'zod'

export type OperationInput<Name extends OperationName> = z.input<OperationByName<Name>['input']>
export type OperationOutput<Name extends OperationName> = z.output<OperationByName<Name>['output']>

/**
 * The run an operation is part of, the operation it came from (`opn_…`) and the person of the
 * site it is for (`usr_…`): the receipt of a change keeps them.
 */
export interface RunOptions {
  readonly run?: string
  readonly parent?: string
  readonly onBehalfOf?: string
}

/** A service binding to the `HollwareOps` entrypoint of a Hollware Worker. */
export interface OpsBinding {
  ops(
    name: string,
    input: unknown,
    options: { readonly token: string } & RunOptions,
  ): Promise<unknown>
}

export interface OpsClientOptions {
  /** The service binding to the `HollwareOps` entrypoint. */
  readonly binding: unknown
  /** A personal token (`hw_pat_…`) or an agent's grant (`hw_agt_…`): every call runs as it, on its site. */
  readonly token: string
}

/** Every operation of Hollware, run over a service binding as one personal token. */
export interface OpsClient {
  call<Name extends OperationName>(
    name: Name,
    input: OperationInput<Name>,
    run?: RunOptions,
  ): Promise<OperationOutput<Name>>
}

function isOpsBinding(value: unknown): value is OpsBinding {
  return typeof value === 'object' && value !== null && 'ops' in value
}

/**
 * The operations of a Hollware over a service binding to its `HollwareOps` entrypoint, run as the
 * personal token given: `createOpsClient({ binding: env.HOLLWARE_OPS, token: env.HOLLWARE_TOKEN })`.
 */
export function createOpsClient(options: OpsClientOptions): OpsClient {
  const { binding, token } = options
  if (!isOpsBinding(binding)) {
    throw new Error(
      `Hollware: the binding is no service binding to the HollwareOps entrypoint: add one to the env of cloudflare.config.ts as bindings.worker({ worker, exportName: 'HollwareOps' }) (to services in a wrangler.jsonc, with "entrypoint": "HollwareOps").`,
    )
  }
  return {
    call: async <Name extends OperationName>(
      name: Name,
      input: OperationInput<Name>,
      run: RunOptions = {},
    ) => (await binding.ops(name, input, { ...run, token })) as OperationOutput<Name>,
  }
}
