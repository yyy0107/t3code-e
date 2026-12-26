import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";

export const TranslationDirection = Schema.Literals(["zh-to-en", "en-to-zh"]);
export type TranslationDirection = typeof TranslationDirection.Type;

export const EnvironmentTranslationRequest = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(100_000)),
  direction: TranslationDirection,
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10_000))),
  modelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
});
export type EnvironmentTranslationRequest = typeof EnvironmentTranslationRequest.Type;

export const EnvironmentTranslationResult = Schema.Struct({
  text: Schema.String,
});
export type EnvironmentTranslationResult = typeof EnvironmentTranslationResult.Type;
