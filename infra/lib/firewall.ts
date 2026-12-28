import { Duration } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import { CfnWebACL } from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';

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
 * Requests one address may make in the window to anything at all, the site's own files included: just under 12 a second
 * on average, a fortieth of the API's own throttle (lib/api.ts): that holds dozens of addresses at this limit. Every request counts because CloudFront
 * chooses who answers by the path as it understands it, and a rule that named the API's paths could be told another
 * one (`/api/x%2f..%2f..%2fphotos` read as /photos here and went to the API there).
 *
 * To the API (3,000 of them): one page of the app is tens of requests, a first load of a very large record about 50
 * more (the people list in parts of 1,000), each picture scrolled into view is one, and an assistant at work a few a
 * second (900 in the window at three a second). A household doing all of that at once stays near half.
 * To the site's files (the other 500): a first load is 8 (the page, its icon, the stylesheet, js/config.js, main.js
 * and the three parts it imports), and everything there is to fetch, the globe, the 3D tree, the editors and the maps
 * with it, 20. A browser keeps them for five minutes, and moving about in the app fetches no page. So the 500 are the
 * whole site 25 times over in five minutes, for one home address.
 */
export const GENERAL_LIMIT = 3500;

/** The web ACL's name and metric name, and the metric names of its rules. */
export const FIREWALL_NAME = 'FamilyHistoryFirewall';
export const ANONYMOUS_RULE = 'AnonymousRatePerAddress';
export const GENERAL_RULE = 'ApiRatePerAddress';

const BLOCK_BODY = 'slow-down';
export const BLOCK_WORDS = 'Too many requests from your connection. Please wait a few minutes and try again.\n';
/** On a blocked answer, so that the app tells it from the API's own throttle and does not ask again (web/src/retry.ts). */
export const BLOCK_HEADER = 'X-FH-Blocked';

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
