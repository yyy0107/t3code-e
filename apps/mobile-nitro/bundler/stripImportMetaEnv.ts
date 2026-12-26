interface BuildOptions {
  readonly transform?: { readonly define?: Readonly<Record<string, string>> };
}

function readNodeEnv(name: string): string {
  const proc = (
    globalThis as { readonly process?: { readonly env?: Record<string, string | undefined> } }
  ).process;
  return proc?.env?.[name]?.trim() ?? "";
}

/**
 * Dev mode outputs ESM for HMR, which leaves `import.meta.env` in the bundle, and Hermes cannot
 * parse it. Release builds strip it on their own.
 * Also injects build-time self-hosted relay configuration into both dev and release bundles.
 */
export default function stripImportMetaEnv(context: { readonly mode: string }) {
  return {
    name: "t3-strip-import-meta-env",
    options(options: BuildOptions) {
      const relayUrl = readNodeEnv("T3CODE_RELAY_URL");
      const selfHostedRaw = readNodeEnv("T3CODE_SELF_HOSTED_AUTH").toLowerCase();
      const selfHostedAuth = selfHostedRaw === "1" || selfHostedRaw === "true";
      const extraDefines: Record<string, string> = {
        __T3_SELF_HOSTED_RELAY_URL__: JSON.stringify(relayUrl),
        __T3_SELF_HOSTED_AUTH__: JSON.stringify(selfHostedAuth),
      };
      if (context.mode === "development") {
        extraDefines["import.meta.env"] = "undefined";
      }
      return {
        ...options,
        transform: {
          ...options.transform,
          define: { ...options.transform?.define, ...extraDefines },
        },
      };
    },
  };
}
