import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as TranslationService from "./TranslationService.ts";

const isTextGenerationError = Schema.is(TextGenerationError);

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "translation",
  Effect.fnUntraced(function* (handlers) {
    const translation = yield* TranslationService.TranslationService;
    return handlers.handle(
      "translate",
      Effect.fn("environment.translation.translate")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.identifier);
        yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
        return yield* translation
          .translate(args.payload)
          .pipe(
            Effect.catch((error) =>
              failEnvironmentInternal(
                "internal_error",
                error,
                isTextGenerationError(error.cause) ? error.cause.detail : undefined,
              ),
            ),
          );
      }),
    );
  }),
).pipe(Layer.provide(TranslationService.layer));
