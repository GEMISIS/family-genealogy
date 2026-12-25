import { App, Tags, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { loadConfig } from '../lib/config';
import { FamilyHistoryStack } from '../lib/family-history-stack';
import { MissingServiceCodeError } from '../lib/service-function';

const app = new App();
const config = loadConfig();
const flag = (name: string) => {
  const v = app.node.tryGetContext(name);
  return v === true || v === 'true';
};

try {
  new FamilyHistoryStack(app, 'FamilyHistoryStack', {
    config,
    env: { account: config.account, region: config.region },
    description: 'Private family-history site (CloudFront, S3, API Gateway, Lambda, Aurora DSQL, DynamoDB, Cognito)',
    terminationProtection: !config.offline,
    webDir: app.node.tryGetContext('webDir'),
  });
} catch (e) {
  if (e instanceof MissingServiceCodeError) {
    console.error(`\n${e.message}\n`);
    process.exit(1);
  }
  throw e;
}

Tags.of(app).add('project', 'family-history');

// cdk-nag: npx cdk synth -c nag=true
if (flag('nag')) Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));
