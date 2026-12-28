import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { Annotations, Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { INFRA_DIR, REPO_ROOT } from './config';

export interface ServiceFunctionProps {
  /** Entry file relative to the repo root, e.g. services/api/src/handler.ts (must export `handler`). */
  entry: string;
  description: string;
  environment: Record<string, string>;
  memorySize?: number;
  timeout?: Duration;
  /** The most of it that run at once (reserved concurrency). Not set: as many as the account's limit lets it. */
  maxConcurrency?: number;
  /**
   * The function uses sharp (a native image library): it is installed beside the bundle for the
   * Lambda platform (Linux, arm64), whatever machine the stack is synthesized on.
   */
  sharp?: boolean;
  /** A folder, relative to the repo root, copied whole beside the bundle under its own name (services/api/assets/card → card/). */
  assets?: string;
}

/**
 * Left out of the bundle. The first six are AWS SDK v3 packages that the Lambda Node.js runtime
 * provides and the code imports. Everything else is bundled, `@aws-sdk/dsql-signer` (and what it
 * pulls in) and `pg` included: the runtime is not known to ship the signer, so nothing relies on
 * it. The last two are optional requires inside `pg` (native bindings, Cloudflare sockets) that
 * are never reached on Lambda and must stay unresolved. The build script of services/api must keep to
 * the same list.
 */
export const EXTERNAL_MODULES = [
  '@aws-sdk/client-cognito-identity-provider',
  '@aws-sdk/client-dynamodb',
  '@aws-sdk/client-s3',
  '@aws-sdk/lib-dynamodb',
  '@aws-sdk/s3-request-presigner',
  '@aws-sdk/client-lambda',
  'pg-native',
  'pg-cloudflare',
];

/**
 * The install of sharp for the Lambda platform, run in the asset after CDK's own `npm ci`, which leaves only the
 * binaries of the machine that synthesizes. CDK has put there a package.json naming sharp at the range of
 * services/api and a copy of the root package-lock.json, so this takes exactly the versions that file pins, each
 * checked against its integrity hash, and fails when the range and the lock disagree. `npm install` would not: it
 * takes the newest release there is.
 */
export const SHARP_INSTALL = 'npm ci --os=linux --cpu=arm64 --libc=glibc --no-audit --no-fund';

/** Thrown when services/api has not been written/checked out yet. */
export class MissingServiceCodeError extends Error {}

/**
 * A Node 26 / ARM64 Lambda bundled from services/api with esbuild (installed as a dev dependency, so
 * no Docker is needed). Each function gets its own log group with one month of retention.
 *
 * If the entry file does not exist the synth stops with a clear message. Passing
 * `-c allowMissingApi=true` instead puts a stub in its place (the api answers 503, anything else
 * throws) so the rest of the stack can be synthesized and reviewed first.
 */
export function serviceFunction(scope: Construct, id: string, props: ServiceFunctionProps): lambda.Function {
  const logGroup = new logs.LogGroup(scope, `${id}Logs`, {
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: RemovalPolicy.DESTROY,
  });
  // Own role instead of AWSLambdaBasicExecutionRole: may write only to its own log group.
  const role = new iam.Role(scope, `${id}Role`, {
    assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
    description: `Execution role for ${id}`,
  });
  role.addToPrincipalPolicy(
    new iam.PolicyStatement({
      actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [logGroup.logGroupArn],
    }),
  );
  const common = {
    role,
    description: props.description,
    runtime: lambda.Runtime.NODEJS_26_X,
    architecture: lambda.Architecture.ARM_64,
    memorySize: props.memorySize ?? 256,
    timeout: props.timeout ?? Duration.seconds(5),
    environment: props.environment,
    ...(props.maxConcurrency === undefined ? {} : { reservedConcurrentExecutions: props.maxConcurrency }),
    logGroup,
    tracing: lambda.Tracing.DISABLED,
  };

  // checked here, where it can be said plainly: a function deployed without them only does less, quietly
  if (props.assets && !existsSync(join(REPO_ROOT, props.assets))) throw new Error(`Files for function ${id} not found: ${props.assets}`);
  const withAssets = (outputDir: string): string[] => (props.assets ? [`cp -R "${join(REPO_ROOT, props.assets)}" "${outputDir}"`] : []);

  const entry = join(REPO_ROOT, props.entry);
  if (!existsSync(entry)) {
    if (scope.node.tryGetContext('allowMissingApi') !== 'true' && scope.node.tryGetContext('allowMissingApi') !== true) {
      throw new MissingServiceCodeError(
        `Lambda entry file not found: ${props.entry}\n` +
          'The CDK stack bundles the Lambda code from services/api. Build services/api first:\n' +
          '  npm install            (at the repo root; installs the services/api workspace)\n' +
          '  npm run build --workspace services/api\n' +
          'To synthesize the infrastructure without the service code (review only, never deploy that),\n' +
          'run: npx cdk synth -c allowMissingApi=true',
      );
    }
    Annotations.of(scope).addWarningV2(
      `fh:missing-entry:${id}`,
      `${props.entry} does not exist; function ${id} is a placeholder stub. Do not deploy this synth.`,
    );
    return new lambda.Function(scope, id, {
      ...common,
      handler: 'index.handler',
      code: lambda.Code.fromInline(
        // the api stub answers 503; any other stub fails, so that a job never looks as if it ran
        id === 'ApiFn'
          ? 'exports.handler = async () => ({ statusCode: 503, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "unavailable", message: "The API has not been deployed yet." }) });'
          : 'exports.handler = async () => { throw new Error("This function has not been deployed yet"); };',
      ),
    });
  }

  // npm workspaces put esbuild in the root node_modules; until the root package exists it is only in
  // infra/node_modules, so put that bin directory on the PATH the bundler (npx esbuild) sees.
  const rootLock = join(REPO_ROOT, 'package-lock.json');
  const depsLockFilePath = existsSync(rootLock) ? rootLock : join(INFRA_DIR, 'package-lock.json');
  const rootEsbuild = join(REPO_ROOT, 'node_modules', '.bin', 'esbuild');
  const bundlingEnv: Record<string, string> = existsSync(rootEsbuild)
    ? {}
    : { PATH: [join(INFRA_DIR, 'node_modules', '.bin'), process.env.PATH ?? ''].join(delimiter) };

  return new NodejsFunction(scope, id, {
    ...common,
    entry,
    handler: 'handler',
    projectRoot: REPO_ROOT,
    depsLockFilePath,
    bundling: {
      format: OutputFormat.ESM,
      target: 'node26',
      platform: 'node',
      minify: true,
      sourceMap: false,
      mainFields: ['module', 'main'],
      // let CommonJS dependencies that call require() work inside the ESM bundle
      banner: "import { createRequire as __fhCreateRequire } from 'node:module'; const require = __fhCreateRequire(import.meta.url);",
      externalModules: EXTERNAL_MODULES,
      forceDockerBundling: false,
      environment: bundlingEnv,
      // sharp is not bundled (it loads a native binary): installed into the asset with npm, and then
      // again for Linux/arm64 (SHARP_INSTALL), whatever machine runs the synth
      ...(props.sharp ? { nodeModules: ['sharp'] } : {}),
      commandHooks: {
        beforeBundling: () => [],
        beforeInstall: () => [],
        afterBundling: (_inputDir: string, outputDir: string) => [
          ...(props.sharp ? [`cd "${outputDir}" && ${SHARP_INSTALL}`] : []),
          ...withAssets(outputDir),
        ],
      },
    },
  });
}
