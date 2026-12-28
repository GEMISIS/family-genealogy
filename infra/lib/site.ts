import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Duration, RemovalPolicy, Annotations } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { Construct } from 'constructs';
// the title and preview tags are written by one function here and in the API, whose share links (/s/*) fall back to them
import { EDGE_HEADER } from '../../services/api/src/core/caller';
import { SHARE_CARD_PATH, SHARE_DESCRIPTION, SHARE_PAGE_CSP } from '../../services/api/src/core/share-tags';
// headers, paths and pages are the same for a site somebody runs on a machine of their own (services/api/src/disk/server.ts)
import { API_PATH_PATTERNS, FIXED_HEADERS, HSTS_DAYS, INVITE_CARD_PATH, INVITE_PAGE_KEY, RESERVED_PATH_PREFIXES, SHARE_PATH_PATTERN, WEB_EXCLUDES, absoluteAssets, appCsp, inviteDescription, renderIndexHtml, renderInviteHtml, runtimeConfig } from '../../services/api/src/core/site-shell';

export { API_PATH_PATTERNS, INVITE_CARD_PATH, INVITE_PAGE_KEY, RESERVED_PATH_PREFIXES, SHARE_CARD_PATH, SHARE_DESCRIPTION, SHARE_PATH_PATTERN, WEB_EXCLUDES, absoluteAssets, appCsp, inviteDescription, renderIndexHtml, renderInviteHtml };

/**
 * The viewer-request function of the static behaviour. /invite is the invite links' page (its own preview card);
 * /invite/ is sent to /invite (a redirect keeps the #fragment, where the code is). The app's clean addresses
 * (/photos, /people/abel-rowan-1915) are its own routes: a GET or HEAD for a path with no file extension and not
 * under a reserved prefix gets the app shell (/index.html), with the same headers, while the address the browser
 * shows stays as it is. So does anything under /photos: a picture's address ends in its id, which may have a dot. Everything else goes to the bucket unchanged; the function only ever rewrites to the shell.
 */
export const SPA_FALLBACK_CODE = [
  'function handler(event) {',
  '  var req = event.request;',
  '  var uri = req.uri;',
  "  if (uri === '/invite') { req.uri = '/invite.html'; return req; }",
  "  if (uri === '/invite/') { return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: '/invite' } } }; }",
  "  var method = req.method || 'GET';",
  "  if (method !== 'GET' && method !== 'HEAD') { return req; }",
  `  var reserved = ${JSON.stringify(RESERVED_PATH_PREFIXES)};`,
  "  var first = uri.split('/')[1] || '';",
  '  if (reserved.indexOf(first) !== -1) { return req; }',
  "  var last = uri.substring(uri.lastIndexOf('/') + 1);",
  "  if (first === 'photos' || last.indexOf('.') === -1) { req.uri = '/index.html'; }",
  '  return req;',
  '}',
].join('\n');

/** Whether the link-preview card has been made (scripts/share-card.ts, before every deploy; CI has none). The API is told the same (`SHARE_CARD`). */
export const hasShareCard = (webDir: string): boolean => existsSync(join(webDir, SHARE_CARD_PATH));

export interface SiteProps {
  domainName: string;
  hostedZone: route53.IHostedZone;
  siteTitle: string;
  /** The short name for the page header, when the configuration gives one. */
  siteShortName?: string;
  /** One line about the site for the link preview's description, when the configuration gives one. */
  siteTagline?: string;
  /** Absolute path to web/. If it does not exist, a one-file placeholder is deployed. */
  webDir: string;
  /** Domain of the HTTP API's execute-api endpoint. */
  apiOriginDomain: string;
  /** Sent to the API with every request, and known to it: it refuses a request without it, and believes what CloudFront says of the viewer's address. */
  edgeKey: string;
  /** The data bucket: images are 302-redirected to presigned URLs on its S3 host. */
  dataBucket: s3.IBucket;
  /** The web firewall to put in front of the distribution (lib/firewall.ts); none when it is switched off. */
  webAclArn?: string;
}

export class Site extends Construct {
  readonly bucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;
  readonly siteUrl: string;

  constructor(scope: Construct, id: string, props: SiteProps) {
    super(scope, id);
    this.siteUrl = `https://${props.domainName}`;

    // --- app shell bucket (no family data; rebuilt from web/ on every deploy) -----------------
    this.bucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      // contains only the app shell, which is redeployed from git; safe to delete with the stack
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // --- certificate (stack is in us-east-1, as CloudFront requires) ---------------------------
    const certificate = new acm.Certificate(this, 'Certificate', {
      domainName: props.domainName,
      validation: acm.CertificateValidation.fromDns(props.hostedZone),
    });

    // --- security headers -------------------------------------------------------------------
    const s3Hosts = [
      `https://${props.dataBucket.bucketRegionalDomainName}`, // <bucket>.s3.us-east-1.amazonaws.com
      `https://${props.dataBucket.bucketDomainName}`, // <bucket>.s3.amazonaws.com (legacy global form)
    ];
    const csp = appCsp(s3Hosts);

    const securityHeaders = (comment: string, referrerPolicy: cloudfront.HeadersReferrerPolicy, contentSecurityPolicy: string): cloudfront.ResponseHeadersPolicyProps => ({
      comment,
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(HSTS_DAYS),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy, override: true },
        contentSecurityPolicy: { contentSecurityPolicy, override: true },
      },
      customHeadersBehavior: {
        customHeaders: Object.entries(FIXED_HEADERS).map(([header, value]) => ({ header, value, override: true })),
      },
      removeHeaders: ['Server'],
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', securityHeaders('Family history security headers', cloudfront.HeadersReferrerPolicy.SAME_ORIGIN, csp));
    // Share links: the address is the secret, so no page is told it (no-referrer), and the page needs nothing but its
    // own words. A policy of its own because these headers replace the ones the API sends.
    const shareHeaders = new cloudfront.ResponseHeadersPolicy(this, 'ShareHeaders', securityHeaders('Family history share links', cloudfront.HeadersReferrerPolicy.NO_REFERRER, SHARE_PAGE_CSP));

    // --- SPA fallback -----------------------------------------------------------------------
    // Done with a viewer-request function on the static behaviour only. CloudFront custom error
    // responses are distribution-wide and would turn real API 403/404 JSON into index.html.
    const spaFallback = new cloudfront.Function(this, 'SpaFallback', {
      comment: 'Serve /index.html for extension-less paths (client-side routes), /invite.html for /invite',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(SPA_FALLBACK_CODE),
    });

    // --- distribution -----------------------------------------------------------------------
    const apiOrigin = new origins.HttpOrigin(props.apiOriginDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
      readTimeout: Duration.seconds(30),
      // (CloudFront writes over a header of this name that a viewer sends)
      customHeaders: { [EDGE_HEADER]: props.edgeKey },
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
      // nothing of the API's is kept at the edge, its errors included (this managed policy switches off the ten seconds
      // CloudFront otherwise keeps a 404 or a 500 for), so the distribution needs no error settings of its own
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // all cookies, query strings and headers except Host (API Gateway needs its own Host)
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: headers,
      compress: true,
    };

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `Family history (${props.domainName})`,
      webAclId: props.webAclArn,
      domainNames: [props.domainName],
      certificate,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      sslSupportMethod: cloudfront.SSLMethod.SNI,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      // The firewall's limits are per address, and AWS WAF counts each IPv6 address by itself: a home line has 2^64 of
      // them or more, a fresh one for every request. A visitor whose network is IPv6 only comes through its translation
      // to IPv4 (docs/deploy.md, "The firewall").
      enableIpv6: false,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [{ function: spaFallback, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: Object.fromEntries(API_PATH_PATTERNS.map((p) => [p, p === SHARE_PATH_PATTERN ? { ...apiBehavior, responseHeadersPolicy: shareHeaders } : apiBehavior])),
    });

    // --- DNS ----------------------------------------------------------------------------------
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
    new route53.ARecord(this, 'AliasA', { zone: props.hostedZone, recordName: props.domainName, target });

    // --- app shell deployment -------------------------------------------------------------------
    const hasWeb = existsSync(props.webDir) && statSync(props.webDir).isDirectory();
    // The page loads dist/main.js, which `npm run build:web` writes from web/src. Without it the
    // deployed site would be an empty shell: say so now.
    if (hasWeb && existsSync(join(props.webDir, 'src')) && !existsSync(join(props.webDir, 'dist', 'main.js'))) {
      Annotations.of(this).addWarningV2('fh:web-not-built', 'web/dist/main.js is missing: run `npm run build:web` before deploying (scripts/deploy.ts does).');
    }
    // index.html is not uploaded as it is: the title and the link-preview tags are filled in here
    // (infra/lib/site.ts renderIndexHtml) so that bots which run no JavaScript can read them.
    const indexPath = join(props.webDir, 'index.html');
    const hasIndex = hasWeb && existsSync(indexPath);
    const hasCard = hasWeb && hasShareCard(props.webDir);
    const hasInviteCard = hasWeb && existsSync(join(props.webDir, INVITE_CARD_PATH));
    const shell = hasWeb
      ? s3deploy.Source.asset(props.webDir, { exclude: hasIndex ? [...WEB_EXCLUDES, 'index.html', INVITE_PAGE_KEY] : WEB_EXCLUDES })
      : s3deploy.Source.data(
          'index.html',
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">' +
            '<title>Coming soon</title></head><body><p>This site is not ready yet.</p></body></html>',
        );
    // geo: whether the Places map geometry is part of the shell, so the app only asks for files that exist
    const hasGeo = hasWeb && existsSync(join(props.webDir, 'geo', 'countries-110m.json'));
    const config = s3deploy.Source.data('js/config.js', runtimeConfig({ title: props.siteTitle, shortName: props.siteShortName, geo: hasGeo }));

    const sources = [shell, config];
    if (hasIndex) {
      const template = readFileSync(indexPath, 'utf8');
      const html = renderIndexHtml(template, { title: props.siteTitle, origin: this.siteUrl, withImage: hasCard, tagline: props.siteTagline });
      sources.push(s3deploy.Source.data('index.html', html));
      // the invite links' page (/invite, by the function above): the same shell, its own title and card;
      // uploaded as invite.html, so it is served as text/html with the same headers and cache rules
      const invite = renderInviteHtml(template, { title: props.siteTitle, shortName: props.siteShortName, origin: this.siteUrl, withImage: hasInviteCard });
      sources.push(s3deploy.Source.data(INVITE_PAGE_KEY, invite));
    }

    new s3deploy.BucketDeployment(this, 'DeployShell', {
      sources,
      destinationBucket: this.bucket,
      prune: true, // removes anything not in web/ (including any stray data/ or p/ objects)
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
      logGroup: new logs.LogGroup(this, 'DeployShellLogs', {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      // short browser cache (files are not fingerprinted), long edge cache (invalidated on deploy)
      cacheControl: [s3deploy.CacheControl.fromString('public, max-age=300, s-maxage=86400')],
    });
  }
}
