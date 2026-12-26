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
export const API_PATH_PATTERNS = ['/api/*', '/mcp', '/mcp/', '/oauth/*', '/.well-known/*', '/robots.txt'] as const;

/**
 * Never uploaded to the site bucket: family data lives only in the private data bucket.
 * Patterns are relative to web/ (CDK asset globs). js/config.js is generated below.
 */
export const WEB_EXCLUDES = [
  'data', 'data/**', 'p', 'p/**', 'js/config.js', '.DS_Store', '**/.DS_Store',
  // the app's sources and build files: only the built bundle (web/dist, from `npm run build:web`) is deployed
  'src', 'src/**', 'build.ts', 'tsconfig.json',
];

/**
 * First path segments that are never the app's pages: the API's (sent to the API by their own behaviours, listed
 * so that a bare /api is not answered with the shell), the shell's asset folders, and the invite page. Kept in step
 * with RESERVED_PREFIXES in web/src/nav-core.ts.
 */
export const RESERVED_PATH_PREFIXES = ['api', 'oauth', 'mcp', '.well-known', 'dist', 'css', 'img', 'js', 'geo', 'data', 'p', 'invite'] as const;

/**
 * The viewer-request function of the static behaviour. /invite is the invite links' page (its own preview card);
 * /invite/ is sent to /invite (a redirect keeps the #fragment, where the code is). The app's clean addresses
 * (/photos, /people/abel-rowan-1915) are its own routes: a GET or HEAD for a path with no file extension and not
 * under a reserved prefix gets the app shell (/index.html), with the same headers, while the address the browser
 * shows stays as it is. Everything else goes to the bucket unchanged; the function only ever rewrites to the shell.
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
  "  if (last.indexOf('.') === -1) { req.uri = '/index.html'; }",
  '  return req;',
  '}',
].join('\n');

/**
 * The shell's own files by absolute address (css/site.css → /css/site.css), so that the page works at any depth of
 * clean address (/people/abel-rowan-1915). Links, anchors (#main) and full URLs are left alone. The static build
 * keeps web/index.html's relative addresses: it is opened from any folder.
 */
export function absoluteAssets(html: string): string {
  return html.replace(/(<(?:link|script|img)\b[^>]*?\s(?:href|src)=")(?![a-z][a-z0-9+.-]*:|\/|#)([^"]+")/gi, (_m, a: string, b: string) => `${a}/${b}`);
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Where the share card is served (scripts/share-card.ts writes web/dist/share-card.png; dist/ is uploaded as it is). */
export const SHARE_CARD_PATH = 'dist/share-card.png';
export const SHARE_DESCRIPTION =
  'A private family record: the family tree, stories, photographs and the places they lived. Relatives join by invitation.';
/** The invite links' own card (scripts/share-card.ts writes it beside the main one). */
export const INVITE_CARD_PATH = 'dist/share-card-invite.png';
/**
 * Invite links are https://<site>/invite#<code>: the path gives them their own preview card (fetchers run no
 * JavaScript and never see the fragment), and the code stays in the fragment, which no server is sent. The page
 * is the same app shell, uploaded under this key; the CloudFront function serves it for /invite.
 */
export const INVITE_PAGE_KEY = 'invite.html';

/** What an invite link's card says. The short name reads as "the Rowan family history"; a full title is used as it is. */
export function inviteDescription(title: string, shortName?: string): string {
  const what = shortName && shortName.trim() ? `the ${shortName.trim()} family history` : title;
  return `You have been invited to ${what}: a private record of the family tree, stories and photographs. Open the link to join.`;
}

/**
 * The public sign-in page with its title and link-preview tags filled in. Preview bots do not run
 * JavaScript, so this must be in the HTML served at /. Only the site title and generic words appear.
 * Without an image (CI has none) the card tags are left out.
 */
export function renderIndexHtml(html: string, opts: { title: string; origin: string; withImage: boolean; tagline?: string }): string {
  // the deployment's own line about itself, when it gives one, then how people join
  const description = opts.tagline && opts.tagline.trim() ? `${opts.tagline.trim().replace(/\.$/, '')}. Relatives join by invitation.` : SHARE_DESCRIPTION;
  return renderShell(html, { pageTitle: opts.title, siteTitle: opts.title, description, url: opts.origin + '/', image: opts.withImage ? `${opts.origin}/${SHARE_CARD_PATH}` : null, imageAlt: opts.title });
}

/**
 * The page served at /invite: the same shell, with "You're invited" in its title and card. Names come from the
 * deployment's configuration only. Without its image (CI has none) the card tags are left out.
 */
export function renderInviteHtml(html: string, opts: { title: string; shortName?: string; origin: string; withImage: boolean }): string {
  const pageTitle = `You\u2019re invited \u00b7 ${opts.title}`;
  return renderShell(html, { pageTitle, siteTitle: opts.title, description: inviteDescription(opts.title, opts.shortName), url: opts.origin + '/invite', image: opts.withImage ? `${opts.origin}/${INVITE_CARD_PATH}` : null, imageAlt: pageTitle });
}

function renderShell(html: string, opts: { pageTitle: string; siteTitle: string; description: string; url: string; image: string | null; imageAlt: string }): string {
  const t = escapeHtml(opts.pageTitle);
  const site = escapeHtml(opts.siteTitle);
  const url = escapeHtml(opts.url);
  const d = escapeHtml(opts.description);
  const meta = (attr: string, k: string, v: string): string => `<meta ${attr}="${k}" content="${v}">`;
  const tags = [
    meta('name', 'description', d),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', site),
    meta('property', 'og:title', t),
    meta('property', 'og:description', d),
    meta('property', 'og:url', url),
  ];
  if (opts.image) {
    const img = escapeHtml(opts.image);
    tags.push(
      meta('property', 'og:image', img),
      meta('property', 'og:image:width', '1200'),
      meta('property', 'og:image:height', '630'),
      meta('property', 'og:image:alt', escapeHtml(opts.imageAlt)),
      meta('name', 'twitter:card', 'summary_large_image'),
      meta('name', 'twitter:title', t),
      meta('name', 'twitter:description', d),
      meta('name', 'twitter:image', img),
    );
  } else {
    tags.push(meta('name', 'twitter:card', 'summary'), meta('name', 'twitter:title', t), meta('name', 'twitter:description', d));
  }
  // function replacers: the values may contain "$"
  return absoluteAssets(html)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${t}</title>`)
    .replace(/<\/title>/, () => `</title>\n${tags.join('\n')}`);
}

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
      comment: 'Serve /index.html for extension-less paths (client-side routes), /invite.html for /invite',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(SPA_FALLBACK_CODE),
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
    const runtimeConfig = s3deploy.Source.data(
      'js/config.js',
      `window.FH = ${JSON.stringify({ mode: 'api', title: props.siteTitle, ...(props.siteShortName ? { shortName: props.siteShortName } : {}), geo: hasGeo })};\n`,
    );

    const sources = [shell, runtimeConfig];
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
