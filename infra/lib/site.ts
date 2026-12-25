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

/** CloudFront paths served by the API (everything else is the static app shell). */
export const API_PATH_PATTERNS = ['/api/*', '/mcp', '/oauth/*', '/.well-known/*'] as const;

/**
 * Never uploaded to the site bucket: family data lives only in the private data bucket.
 * Patterns are relative to web/ (CDK asset globs). js/config.js is generated below.
 */
export const WEB_EXCLUDES = [
  'data', 'data/**', 'p', 'p/**', 'js/config.js', '.DS_Store', '**/.DS_Store',
  // the app's sources and build files: only the built bundle (web/dist, from `npm run build:web`) is deployed
  'src', 'src/**', 'build.ts', 'tsconfig.json',
];

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Where the share card is served (scripts/share-card.ts writes web/dist/share-card.png; dist/ is uploaded as it is). */
export const SHARE_CARD_PATH = 'dist/share-card.png';
export const SHARE_DESCRIPTION =
  'A private family record: the family tree, stories, photographs and the places they lived. Relatives join by invitation.';

/**
 * The public sign-in page with its title and link-preview tags filled in. Preview bots do not run
 * JavaScript, so this must be in the HTML served at /. Only the site title and generic words appear.
 * Without an image (CI has none) the card tags are left out.
 */
export function renderIndexHtml(html: string, opts: { title: string; origin: string; withImage: boolean }): string {
  const t = escapeHtml(opts.title);
  const url = escapeHtml(opts.origin + '/');
  const d = escapeHtml(SHARE_DESCRIPTION);
  const meta = (attr: string, k: string, v: string): string => `<meta ${attr}="${k}" content="${v}">`;
  const tags = [
    meta('name', 'description', d),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', t),
    meta('property', 'og:title', t),
    meta('property', 'og:description', d),
    meta('property', 'og:url', url),
  ];
  if (opts.withImage) {
    const img = escapeHtml(`${opts.origin}/${SHARE_CARD_PATH}`);
    tags.push(
      meta('property', 'og:image', img),
      meta('property', 'og:image:width', '1200'),
      meta('property', 'og:image:height', '630'),
      meta('property', 'og:image:alt', t),
      meta('name', 'twitter:card', 'summary_large_image'),
      meta('name', 'twitter:title', t),
      meta('name', 'twitter:description', d),
      meta('name', 'twitter:image', img),
    );
  } else {
    tags.push(meta('name', 'twitter:card', 'summary'), meta('name', 'twitter:title', t), meta('name', 'twitter:description', d));
  }
  // function replacers: the values may contain "$"
  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${t}</title>`)
    .replace(/<\/title>/, () => `</title>\n${tags.join('\n')}`);
}

export interface SiteProps {
  domainName: string;
  hostedZone: route53.IHostedZone;
  siteTitle: string;
  /** The short name for the page header, when the configuration gives one. */
  siteShortName?: string;
  /** Absolute path to web/. If it does not exist, a one-file placeholder is deployed. */
  webDir: string;
  /** Domain of the HTTP API's execute-api endpoint. */
  apiOriginDomain: string;
  /** The data bucket: images are 302-redirected to presigned URLs on its S3 host. */
  dataBucket: s3.IBucket;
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
    const csp = [
      "default-src 'self'",
      // scripts: our own bundle only (the map libraries are part of it). No inline, no eval, no other origin.
      "script-src 'self'",
      // stylesheets: our own + Google Fonts; inline style="" attributes only (no inline <style>)
      "style-src 'self' https://fonts.googleapis.com",
      "style-src-attr 'unsafe-inline'",
      "font-src 'self' https://fonts.gstatic.com",
      // images: our own, data:/blob: (generated), and presigned redirects to the data bucket
      `img-src 'self' data: blob: ${s3Hosts.join(' ')}`,
      // fetch: our own API, plus the data bucket's regional host for one thing only: the presigned PUT
      // that sends an attachment straight to the upload quarantine (the URL is signed by the API)
      `connect-src 'self' ${s3Hosts[0]}`,
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      // form-action deliberately unset: /oauth/authorize redirects to MCP clients' (localhost) callbacks
      'upgrade-insecure-requests',
    ].join('; ');

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'Family history security headers',
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(730),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.SAME_ORIGIN, override: true },
        contentSecurityPolicy: { contentSecurityPolicy: csp, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'X-Robots-Tag', value: 'noindex, nofollow', override: true },
          { header: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()', override: true },
        ],
      },
      removeHeaders: ['Server'],
    });

    // --- SPA fallback -----------------------------------------------------------------------
    // Done with a viewer-request function on the static behaviour only. CloudFront custom error
    // responses are distribution-wide and would turn real API 403/404 JSON into index.html.
    const spaFallback = new cloudfront.Function(this, 'SpaFallback', {
      comment: 'Serve /index.html for extension-less paths (client-side routes)',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        [
          'function handler(event) {',
          '  var req = event.request;',
          '  var uri = req.uri;',
          "  var last = uri.substring(uri.lastIndexOf('/') + 1);",
          "  if (last === '' || last.indexOf('.') === -1) { req.uri = '/index.html'; }",
          '  return req;',
          '}',
        ].join('\n'),
      ),
    });

    // --- distribution -----------------------------------------------------------------------
    const apiOrigin = new origins.HttpOrigin(props.apiOriginDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      originSslProtocols: [cloudfront.OriginSslPolicy.TLS_V1_2],
      readTimeout: Duration.seconds(30),
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      // all cookies, query strings and headers except Host (API Gateway needs its own Host)
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: headers,
      compress: true,
    };

    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `Family history (${props.domainName})`,
      domainNames: [props.domainName],
      certificate,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      sslSupportMethod: cloudfront.SSLMethod.SNI,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      enableIpv6: true,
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
      additionalBehaviors: Object.fromEntries(API_PATH_PATTERNS.map((p) => [p, apiBehavior])),
    });

    // --- DNS ----------------------------------------------------------------------------------
    const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(this.distribution));
    new route53.ARecord(this, 'AliasA', { zone: props.hostedZone, recordName: props.domainName, target });
    new route53.AaaaRecord(this, 'AliasAAAA', { zone: props.hostedZone, recordName: props.domainName, target });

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
    const hasCard = hasWeb && existsSync(join(props.webDir, SHARE_CARD_PATH));
    const shell = hasWeb
      ? s3deploy.Source.asset(props.webDir, { exclude: hasIndex ? [...WEB_EXCLUDES, 'index.html'] : WEB_EXCLUDES })
      : s3deploy.Source.data(
          'index.html',
          '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">' +
            '<title>Coming soon</title></head><body><p>This site is not ready yet.</p></body></html>',
        );
    // geo: whether the Places map geometry is part of the shell, so the app only asks for files that exist
    const hasGeo = hasWeb && existsSync(join(props.webDir, 'geo', 'countries-110m.json'));
    const runtimeConfig = s3deploy.Source.data(
      'js/config.js',
      `window.FH = ${JSON.stringify({ mode: 'api', title: props.siteTitle, ...(props.siteShortName ? { shortName: props.siteShortName } : {}), geo: hasGeo })};\n`,
    );

    const sources = [shell, runtimeConfig];
    if (hasIndex) {
      const html = renderIndexHtml(readFileSync(indexPath, 'utf8'), { title: props.siteTitle, origin: this.siteUrl, withImage: hasCard });
      sources.push(s3deploy.Source.data('index.html', html));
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
