import { Duration } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';
import { ANONYMOUS_LIMIT, ANONYMOUS_PATHS, BLOCK_HEADER, BLOCK_WORDS, GENERAL_LIMIT, RATE_WINDOW_SEC } from '../../services/api/src/core/limits';

// (the numbers, and why they are what they are: shared with a self-hosted site, whose own process holds them)
export { ANONYMOUS_LIMIT, ANONYMOUS_PATHS, BLOCK_HEADER, BLOCK_WORDS, GENERAL_LIMIT, RATE_WINDOW_SEC };

/** The web ACL's name and metric name, and the metric names of its rules. */
export const FIREWALL_NAME = 'FamilyHistoryFirewall';
export const ANONYMOUS_RULE = 'AnonymousRatePerAddress';
export const GENERAL_RULE = 'ApiRatePerAddress';

const BLOCK_BODY = 'slow-down';

/**
 * The ways a path is read before it is held against the strict rule's paths; one that fits is enough. The API answers
 * a path as it was written or decoded once (doubled slashes and a closing one do not matter to it), and CloudFront
 * sends it whatever comes out under /api/, /oauth/ or /s/ once dots are resolved. Reading it decoded and resolved
 * alone is not enough: that turns `/s/x%2f..%2f..%2fphotos` into /photos, which the API answers as a share link.
 */
const READINGS = [[], ['URL_DECODE'], ['URL_DECODE', 'NORMALIZE_PATH'], ['NORMALIZE_PATH', 'URL_DECODE']] as const;

/** Conditions for paths that begin like one of `patterns` (`/s/*`), in any of the readings, in either case. */
function pathsLike(patterns: readonly string[]): CfnWebACL.StatementProperty {
  const regexString = `^(?:${patterns.map((p) => p.replace(/\*$/, '').replace(/\//g, '/+')).join('|')})`;
  return {
    orStatement: {
      statements: READINGS.map((reading) => ({
        regexMatchStatement: { fieldToMatch: { uriPath: {} }, regexString, textTransformations: [...reading, 'LOWERCASE'].map((type, priority) => ({ priority, type })) },
      })),
    },
  };
}

/** A limit per address: on the paths given, or on every request. */
function rateRule(name: string, priority: number, limit: number, paths?: readonly string[]): CfnWebACL.RuleProperty {
  return {
    name,
    priority,
    statement: {
      rateBasedStatement: {
        // each address by itself: AWS WAF cannot count a whole IPv6 network as one, so the distribution has no IPv6 (lib/site.ts)
        aggregateKeyType: 'IP',
        limit,
        evaluationWindowSec: RATE_WINDOW_SEC,
        ...(paths ? { scopeDownStatement: pathsLike(paths) } : {}),
      },
    },
    action: {
      block: {
        customResponse: {
          responseCode: 429,
          customResponseBodyKey: BLOCK_BODY,
          responseHeaders: [{ name: 'Retry-After', value: String(RATE_WINDOW_SEC) }, { name: BLOCK_HEADER, value: '1' }],
        },
      },
    },
    // Counted, not sampled: a sample keeps the path for three hours for whoever may read samples, and the path of a
    // share link (/s/<token>) is its secret, which nothing can blank there. The alarm needs the count only.
    visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name, sampledRequestsEnabled: false },
  };
}

/**
 * A web firewall (AWS WAF) for the CloudFront distribution, with two limits per client address. The API's throttle
 * is one bucket for the whole site, so without these one stranger could keep everyone at "too many requests".
 *
 * A web ACL for CloudFront can only be made in us-east-1, which is where lib/config.ts keeps the whole stack.
 * There are no managed rule groups
 * and no logging: each would add a charge. It does not cover the API's own execute-api address, where the
 * function itself refuses everybody (docs/deploy.md, "The firewall").
 */
export class Firewall extends Construct {
  readonly arn: string;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    const acl = new CfnWebACL(this, 'Acl', {
      name: FIREWALL_NAME,
      description: 'Family history: a limit per address on what reaches the site',
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      customResponseBodies: { [BLOCK_BODY]: { contentType: 'TEXT_PLAIN', content: BLOCK_WORDS } },
      // not sampled either: these are the requests let through, with a member's cookies on them
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: FIREWALL_NAME, sampledRequestsEnabled: false },
      // nothing is sampled or logged now; should somebody switch either on in the console, these are blanked in it
      dataProtectionConfig: {
        dataProtections: [
          { field: { fieldType: 'SINGLE_HEADER', fieldKeys: ['authorization', 'cookie'] }, action: 'SUBSTITUTION' },
          { field: { fieldType: 'QUERY_STRING' }, action: 'SUBSTITUTION' },
        ],
      },
      rules: [
        rateRule(ANONYMOUS_RULE, 0, ANONYMOUS_LIMIT, ANONYMOUS_PATHS),
        rateRule(GENERAL_RULE, 1, GENERAL_LIMIT),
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
