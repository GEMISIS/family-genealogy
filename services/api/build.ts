// Bundles the Lambda entry points into dist/<name>/index.mjs (handler: index.handler).
// The CDK stack bundles the same entry files itself with the same settings (infra/lib/service-function.ts);
// this script exists so the bundles can be built and inspected without CDK:  npx tsx build.ts
import { cp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const here = import.meta.dirname;

const entries: Record<string, string> = {
  api: 'src/handler.ts',
  export: 'src/exportHandler.ts',
  image: 'src/imageHandler.ts',
  copy: 'src/copyHandler.ts',
};

// The Node 26 Lambda runtime ships the AWS SDK v3 clients; these are the ones the code imports.
// Everything else is bundled: aws-jwt-verify, node-postgres, and @aws-sdk/dsql-signer (not relied on
// to be in the runtime), and @aws-sdk/client-sesv2 (the security notices; bundled here as in the CDK
// bundle, whose external list is infra/lib/service-function.ts). pg-native and pg-cloudflare are optional requires of pg that are never loaded.
// sharp (the image function) is a native library: it is installed beside the bundle, never inside it.
const EXTERNAL = ['@aws-sdk/client-cognito-identity-provider', '@aws-sdk/client-dynamodb', '@aws-sdk/client-s3', '@aws-sdk/lib-dynamodb', '@aws-sdk/s3-request-presigner', '@aws-sdk/client-lambda', 'pg-native', 'pg-cloudflare', 'sharp'];

await rm(join(here, 'dist'), { recursive: true, force: true });

for (const [name, entry] of Object.entries(entries)) {
  const result = await build({
    absWorkingDir: here,
    entryPoints: [entry],
    outfile: `dist/${name}/index.mjs`,
    bundle: true,
    platform: 'node',
    target: 'node26',
    format: 'esm',
    mainFields: ['module', 'main'],
    external: EXTERNAL,
    // lets CommonJS dependencies that call require() work inside the ESM bundle
    banner: {
      js: "import { createRequire as __fhCreateRequire } from 'node:module'; const require = __fhCreateRequire(import.meta.url);",
    },
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    metafile: true,
    logLevel: 'warning',
  });
  const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
  console.log(`dist/${name}/index.mjs  ${(bytes / 1024).toFixed(1)} kB`);
}

// the photograph and the fonts of the link-preview cards: files beside the image bundle (src/core/card-art.ts)
await cp(join(here, 'assets', 'card'), join(here, 'dist', 'image', 'card'), { recursive: true });
