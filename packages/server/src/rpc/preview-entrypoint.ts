import { WorkerEntrypoint } from 'cloudflare:workers'
import type { HollwareEnv, HollwarePreviewRpc, HollwareWorker } from '../index.ts'
import type { RpcDeps } from './methods.ts'
import { createPreviewRpc } from './preview.ts'

export function createPreviewEntrypoint(deps: RpcDeps): HollwareWorker['HollwarePreview'] {
  return class HollwarePreview extends WorkerEntrypoint<HollwareEnv> implements HollwarePreviewRpc {
    redeem(...args: Parameters<HollwarePreviewRpc['redeem']>) {
      return createPreviewRpc(deps, this.env).redeem(...args)
    }

    getEntry(...args: Parameters<HollwarePreviewRpc['getEntry']>) {
      return createPreviewRpc(deps, this.env).getEntry(...args)
    }

    listEntries(...args: Parameters<HollwarePreviewRpc['listEntries']>) {
      return createPreviewRpc(deps, this.env).listEntries(...args)
    }

    getNavigation(...args: Parameters<HollwarePreviewRpc['getNavigation']>) {
      return createPreviewRpc(deps, this.env).getNavigation(...args)
    }

    resolvePath(...args: Parameters<HollwarePreviewRpc['resolvePath']>) {
      return createPreviewRpc(deps, this.env).resolvePath(...args)
    }

    getMenu(...args: Parameters<HollwarePreviewRpc['getMenu']>) {
      return createPreviewRpc(deps, this.env).getMenu(...args)
    }

    getTranslations(...args: Parameters<HollwarePreviewRpc['getTranslations']>) {
      return createPreviewRpc(deps, this.env).getTranslations(...args)
    }

    describeSite(...args: Parameters<HollwarePreviewRpc['describeSite']>) {
      return createPreviewRpc(deps, this.env).describeSite(...args)
    }

    search(...args: Parameters<HollwarePreviewRpc['search']>) {
      return createPreviewRpc(deps, this.env).search(...args)
    }

    listRedirects(...args: Parameters<HollwarePreviewRpc['listRedirects']>) {
      return createPreviewRpc(deps, this.env).listRedirects(...args)
    }
  }
}
