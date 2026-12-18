export {
  BUILT_IN_CONTRACT_IDS,
  describeBuiltInContracts,
  isRefusal,
  REFUSAL_CONTRACT_IDS,
  type BuiltInContractId,
} from './builtin.ts'
export {
  assetAltViolations,
  assetReferencesOf,
  missingAssetViolation,
  type AssetAltCheck,
  type AssetAlts,
  type AssetReference,
} from './assets.ts'
export { CATALOG, catalogRule, describeCatalog, type CatalogRule } from './catalog.ts'
export { describeContract, type ContractDescription } from './description.ts'
export { canonicalJson } from './hash.ts'
export {
  contracts,
  type BuiltInOptions,
  type ContractText,
  type CustomContractOptions,
} from './opt-in.ts'
export { isBuiltInContract } from './registry.ts'
export { referencedSlugs, referenceTarget, type ReferenceParams } from './rules.ts'
export { runContracts, type RunContractsInput } from './run.ts'
export { sizeLimitViolation } from './size.ts'
export type {
  AcknowledgedWarning,
  Contract,
  ContractContext,
  ContractFinding,
  EntryFacts,
  EntryLookup,
  EntryRef,
  Phase,
  Severity,
  Verdict,
  Violation,
} from './types.ts'
export {
  childrenViolation,
  parentViolation,
  publishedTranslationViolation,
  routeViolation,
  uniqueSlugViolation,
  uniqueTranslationViolation,
} from './unique.ts'
