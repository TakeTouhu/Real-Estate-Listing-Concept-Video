/**
 * @app/ai-providers — Vision/analysis adapters behind stable interfaces (room classification, quality, moderation). Implemented in Phase 3.
 *
 * Phase 0 placeholder: this package establishes the module boundary described
 * in CLAUDE.md and SystemArchitecture.md. It intentionally contains no
 * business logic yet.
 */
export const PACKAGE_NAME = "@app/ai-providers";

export {
  DeterministicImageAnalysisProvider,
  type DeterministicAnalysisProviderOptions,
} from "./deterministic-analysis-provider";
export { createImageAnalysisProvider } from "./factory";
export {
  createFakeContentModerator,
  type FakeContentModeratorOptions,
} from "./content-moderation/fake";
