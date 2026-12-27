import { Duration } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import { API_PATH_PATTERNS } from './site';

/** How far back the firewall counts, in seconds, each time it looks at an address. */
export const RATE_WINDOW_SEC = 300;

/**
 * Requests one address may make in the window to what needs no sign-in and costs something or can be abused:
 * signing in, registering and password emails (/api/auth/*), an assistant's registration, consent page and tokens
 * (/oauth/*), and share links, whose card is drawn on request. A person signing in for the first time makes about
 * ten such requests, a browser renews its session about once an hour, and so does each connected assistant, so ten
 * relatives setting themselves up behind one home address stay under this. It is half a request a second.
 */
export const ANONYMOUS_LIMIT = 150;
export const ANONYMOUS_PATHS = ['/api/auth/*', '/oauth/register*', '/oauth/token*', '/oauth/authorize*', '/s/*'] as const;

/**
 * Requests one address may make in the window to anything the API answers: 10 a second on average, a fifth of the
 * API's own throttle (lib/api.ts). One page of the app is tens of requests, a first load of a very large record
 * about 50 more (the people list in parts of 1,000), each picture scrolled into view is one, and an assistant at
 * work a few a second (900 in the window at three a second). A household doing all of that at once stays near half.
 */
export const GENERAL_LIMIT = 3000;

/** The web ACL's name and metric name, and the metric names of its rules. */
export const FIREWALL_NAME = 'FamilyHistoryFirewall';
export const ANONYMOUS_RULE = 'AnonymousRatePerAddress';
export const GENERAL_RULE = 'ApiRatePerAddress';

const BLOCK_BODY = 'slow-down';
export const BLOCK_WORDS = 'Too many requests from your connection. Please wait a few minutes and try again.\n';

/** A CloudFront-style path pattern as a condition: a closing * means "starts with". */
function pathIs(pattern: string): CfnWebACL.StatementProperty {
  return {
    byteMatchStatement: {
      fieldToMatch: { uriPath: {} },
      positionalConstraint: pattern.endsWith('*') ? 'STARTS_WITH' : 'EXACTLY',
      searchString: pattern.replace(/\*$/, ''),
      // the path as it will be understood, so that //api/… or %61pi is counted like /api/…
      textTransformations: [
        { priority: 0, type: 'URL_DECODE' },
        { priority: 1, type: 'NORMALIZE_PATH' },
      ],
    },
  };
}

function rateRule(name: string, priority: number, limit: number, paths: readonly string[]): CfnWebACL.RuleProperty {
  return {
    name,
    priority,
    statement: {
      rateBasedStatement: {
        aggregateKeyType: 'IP',
        limit,
        evaluationWindowSec: RATE_WINDOW_SEC,
        scopeDownStatement: { orStatement: { statements: paths.map(pathIs) } },
      },
    },
    action: {
      block: {
        customResponse: {
          responseCode: 429,
          customResponseBodyKey: BLOCK_BODY,
          responseHeaders: [{ name: 'Retry-After', value: String(RATE_WINDOW_SEC) }],
        },
      },
    },
    // only what a rule blocks is sampled: the owner can see who was turned away, and nothing of ordinary use
    visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name, sampledRequestsEnabled: true },
  };
}

/**
 * A web firewall (AWS WAF) for the CloudFront distribution, with two limits per client address. The API's throttle
 * is one bucket for the whole site, so without these one stranger could keep everyone at "too many requests".
 *
 * A web ACL for CloudFront can only be made in us-east-1, which is where lib/config.ts keeps the whole stack.
 * The static app shell is in neither rule (CloudFront and the bucket carry it). There are no managed rule groups
 * and no logging: each would add a charge. It does not cover the API's own execute-api address (docs/deploy.md,
 * "The firewall").
 */
export class Firewall extends Construct {
  readonly arn: string;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    const acl = new CfnWebACL(this, 'Acl', {
      name: FIREWALL_NAME,
      description: 'Family history: a limit per address on what reaches the API',
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      customResponseBodies: { [BLOCK_BODY]: { contentType: 'TEXT_PLAIN', content: BLOCK_WORDS } },
      // not sampled: these are the requests let through, with a member's cookies on them
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: FIREWALL_NAME, sampledRequestsEnabled: false },
      // a blocked request's sample is kept for three hours; cookies, tokens and query strings are blanked in it
      dataProtectionConfig: {
        dataProtections: [
          { field: { fieldType: 'SINGLE_HEADER', fieldKeys: ['authorization', 'cookie'] }, action: 'SUBSTITUTION' },
          { field: { fieldType: 'QUERY_STRING' }, action: 'SUBSTITUTION' },
        ],
      },
      rules: [
        rateRule(ANONYMOUS_RULE, 0, ANONYMOUS_LIMIT, ANONYMOUS_PATHS),
        // every path CloudFront sends to the API, so that a new one cannot be left out
        rateRule(GENERAL_RULE, 1, GENERAL_LIMIT, API_PATH_PATTERNS),
      ],
    });
    this.arn = acl.attrArn;
  }

  /** How many requests the rules turned away. A CloudFront web ACL's metrics are in us-east-1, with no Region dimension. */
  blockedRequests(period: Duration): cloudwatch.Metric {
    return new cloudwatch.Metric({
      namespace: 'AWS/WAFV2',
      metricName: 'BlockedRequests',
      dimensionsMap: { WebACL: FIREWALL_NAME, Rule: 'ALL' },
      statistic: cloudwatch.Stats.SUM,
      period,
    });
  }
}
