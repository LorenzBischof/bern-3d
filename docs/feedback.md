# The feedback form

**Feedback** on the map opens a form that needs no login. What is written there, at most 500 characters, becomes a public issue with the
label `feedback`, with a link to the view shown when it was sent. The link has `weather=none`, as rain or snow would hide what the feedback is
about from the agents that look into it. **Share** keeps the weather.

The page is static, so a small Cloudflare Worker ([`feedback/worker.js`](../feedback/worker.js)) takes the form and opens
the issue as a GitHub App. An issue is opened only when

- [Turnstile](https://developers.cloudflare.com/turnstile/), Cloudflare's check for bots, lets it pass; most people see nothing of it,
- the visitor's address sent at most 5 in the last minute (roughly, as each Cloudflare location counts for itself),
- fewer than about 30 were opened in the last 24 hours, from everyone together. Deleted ones don't count: during a
  flood, stop the Worker before you clean up.

The text is put in a code block, so links, pictures and mentions in it do nothing. Treat it as
written by a stranger all the same, above all when an agent reads it.

The button is left out while the form in `viewer/index.html` has no `action` and `data-sitekey`.

## Setting it up

1. **Turnstile:** in the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/turnstile) add a widget in *Managed*
   mode for the site's hostname (`lorenzbischof.ch`). It gives a site key, which is public, and a secret key.
2. **GitHub App:** [register one](https://github.com/settings/apps/new) with any name and homepage, *Webhook* turned off and one repository
   permission, *Issues: Read and write*. Generate a private key, which downloads a `.pem` file, and install the app on this repository only.
   Put its client ID, which is public, into `feedback/wrangler.jsonc`.
3. **Label:** `gh label create feedback -R LorenzBischof/bern-3d`
4. **Worker:** in `feedback/`, with Node installed. Wrangler asks to sign in to Cloudflare the first time.

   ```sh
   npx wrangler@4 secret put TURNSTILE_SECRET   # paste the secret key
   npx wrangler@4 secret put GITHUB_KEY < ~/Downloads/APP.private-key.pem
   npx wrangler@4 deploy
   ```

   The first command offers to create the Worker. The last one prints its address. Delete the `.pem` file then.
5. **Page:** put the Worker's address into the form's `action` and the site key into `data-sitekey` in `viewer/index.html`.

Deploy again after a change to `feedback/`; GitHub Actions doesn't. The Worker takes the form only from the page at `SITE` in
`feedback/wrangler.jsonc`, and errors are in its logs in the dashboard. To stop all feedback, empty `action`; to stop
it at once, delete the Worker.
