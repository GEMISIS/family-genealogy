import { ArnFormat, Duration, Stack } from 'aws-cdk-lib';
import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sns from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';

export interface MonitoringProps {
  /** Monthly cost budget in US dollars. */
  budgetUsd: number;
  /** Where alerts go. Without it the budget and the alarms exist, and nobody is told. */
  alertEmail?: string;
  apiFn: lambda.IFunction;
  exportFn: lambda.IFunction;
  /** Requests the web firewall turned away in 5 minutes; none when it is switched off. */
  blockedRequests?: cloudwatch.IMetric;
}

/**
 * What tells the owner that the site costs more than expected or has stopped working.
 *
 * - A monthly AWS Budgets cost budget. It covers the whole account, not this stack alone: a budget
 *   can only be narrowed to the stack by a cost-allocation tag, and those have to be activated by
 *   hand in Billing first. Costs are counted after credits and refunds (the Budgets default), so the
 *   figure is what would be charged. With an alert address it emails at 80 % and 100 % of the amount
 *   spent and when the month is forecast to end above it; without one it has no notifications
 *   (CloudFormation allows that: `NotificationsWithSubscribers` is optional) and is only something
 *   to look at in the Billing console.
 * - Two CloudWatch alarms on the Lambda `Errors` metric: the api function (5 or more in 5 minutes)
 *   and the nightly export (any). `Errors` counts invocations that threw or timed out, not HTTP 4xx
 *   or 5xx answers the code returned on purpose.
 * - With an alert address and the web firewall, a third alarm: 20 or more requests blocked in 5 minutes.
 * - With an alert address, one SNS topic with an email subscription as the alarms' action. Amazon
 *   SNS sends that address a confirmation link once; nothing is delivered until it is followed.
 *   Budget emails come from AWS Budgets directly and need no confirmation.
 */
export class Monitoring extends Construct {
  readonly budget: CfnBudget;
  readonly apiErrors: cloudwatch.Alarm;
  readonly exportErrors: cloudwatch.Alarm;
  /** Only when an alert address is configured. */
  readonly topic?: sns.Topic;
  /** Only with an alert address and the web firewall. */
  readonly firewallBlocks?: cloudwatch.Alarm;

  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const stack = Stack.of(this);
    if (!(props.budgetUsd > 0)) throw new Error(`Monitoring: budgetUsd must be greater than 0 (got ${props.budgetUsd})`);

    // --- budget -----------------------------------------------------------------------------------
    const email = props.alertEmail;
    const notify = (notificationType: 'ACTUAL' | 'FORECASTED', threshold: number): CfnBudget.NotificationWithSubscribersProperty => ({
      notification: { notificationType, comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'PERCENTAGE' },
      subscribers: [{ subscriptionType: 'EMAIL', address: email as string }],
    });
    // No BudgetName: CloudFormation names it. A change to the notifications replaces the budget, and
    // the replacement is created before the old one is deleted, which a fixed name would not survive.
    this.budget = new CfnBudget(this, 'Budget', {
      budget: {
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
      },
      notificationsWithSubscribers: email ? [notify('ACTUAL', 80), notify('ACTUAL', 100), notify('FORECASTED', 100)] : undefined,
    });

    // --- alarms -----------------------------------------------------------------------------------
    const errorAlarm = (alarmId: string, fn: lambda.IFunction, threshold: number, alarmDescription: string) =>
      new cloudwatch.Alarm(this, alarmId, {
        alarmDescription,
        metric: fn.metricErrors({ period: Duration.minutes(5), statistic: cloudwatch.Stats.SUM }),
        threshold,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        // a function that was not invoked reports nothing: that is quiet, not broken
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    this.apiErrors = errorAlarm('ApiErrors', props.apiFn, 5, 'Family history: the api function failed 5 or more times in 5 minutes (threw or timed out).');
    this.exportErrors = errorAlarm('ExportErrors', props.exportFn, 1, 'Family history: the nightly database export to S3 failed.');

    // --- where the alarms go ----------------------------------------------------------------------
    if (email) {
      this.topic = new sns.Topic(this, 'AlertTopic', {
        displayName: 'Family history alerts',
        enforceSSL: true,
      });
      // enforceSSL gives the topic a policy of its own, which takes the place of the default one
      // (that default is what lets an account's alarms publish). So say it: CloudWatch alarms of
      // this account and region may publish, and nothing else may.
      this.topic.addToResourcePolicy(
        new iam.PolicyStatement({
          sid: 'AllowAlarmsOfThisAccount',
          actions: ['sns:Publish'],
          principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
          resources: [this.topic.topicArn],
          conditions: {
            ArnLike: { 'aws:SourceArn': stack.formatArn({ service: 'cloudwatch', resource: 'alarm', resourceName: '*', arnFormat: ArnFormat.COLON_RESOURCE_NAME }) },
            StringEquals: { 'aws:SourceAccount': stack.account },
          },
        }),
      );
      this.topic.addSubscription(new EmailSubscription(email));
      const action = new SnsAction(this.topic);
      this.apiErrors.addAlarmAction(action);
      this.exportErrors.addAlarmAction(action);
      // made only where it can tell someone: the blocked requests are in the firewall's own metrics either way
      if (props.blockedRequests) {
        this.firewallBlocks = new cloudwatch.Alarm(this, 'FirewallBlocks', {
          alarmDescription: 'Family history: the web firewall blocked 20 or more requests in 5 minutes (docs/deploy.md, "The firewall").',
          metric: props.blockedRequests,
          threshold: 20,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          datapointsToAlarm: 1,
          // nothing blocked reports nothing
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        });
        this.firewallBlocks.addAlarmAction(action);
      }
    }
  }
}
