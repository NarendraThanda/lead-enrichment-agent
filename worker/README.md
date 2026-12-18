# Public contact service

The website is served from the repository's `gh-pages` branch. This directory holds the server-side lookup code. The local FastAPI agent works independently.

Run `node --test worker/worker.test.mjs` from the repository root with Node 22+. Run `node --test tests/contacts.test.mjs` in a checkout of `gh-pages` for parser and browser fallback tests.

For a separate deployment, set a unique Worker name and rate limit namespace IDs in `wrangler.jsonc`, set the frontend origin in `worker.mjs`, and use an account authorized for Workers AI. Run `npx wrangler deploy` from this folder. Point the endpoint in `static/fast.js` on the Pages branch to your deployment. No credentials belong in the website or repository.

The endpoint accepts a public hostname on `GET /contacts?domain=example.org`. Cloudflare handles HTTPS fetching and model access. The handler restricts redirects to the requested site, drops query strings, checks the browser origin and returns structured contact data only. The Origin header is not authentication. Shared caches store public results for one hour. Workers limits are 12 uncached requests per client and 6 model calls per location per minute. These limits do not set a billing cap. Monitor account usage before increasing traffic.

The extraction rules in `contacts.mjs` mirror the parser in the Pages branch's `static/contacts.js`. Keep those rules aligned when changing email or phone matching.
