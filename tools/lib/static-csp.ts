/* The Content-Security-Policy of the static site, written into its index.html as a <meta> (tools/assemble-site.ts):
   that build is a folder of files with no server of its own to send headers. It is the deployed site's policy
   (infra/lib/site.ts; a test there holds the two together) as far as a <meta> and a folder can carry it. Left out:
   - frame-ancestors 'none': browsers ignore it in a <meta>, so another page can still show this one in a frame;
   - upgrade-insecure-requests: the folder is looked at on http://localhost too, and every file of it is its own;
   - the storage hosts of img-src and connect-src: here everything is beside the page.
   The other headers (nosniff, HSTS, Referrer-Policy) are for whoever serves the folder to set. */
export const STATIC_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "style-src-attr 'unsafe-inline'",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');
