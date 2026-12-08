# cards

A full-stack app: an Angular UI (`cards-ui`) and a Spring Boot API on AWS Lambda
(`cards-api`), with Cognito sign-in, a Neon PostgreSQL schema of its own, and one CloudFront
distribution at https://cards.acombs-dev.com that serves the UI, sends `/api/*`, `/actuator/*` and
the API docs to the API, and serves the card photos at `/images/photos/`. See each folder's README
for details.

`project.json` holds the only per-app settings: name, display name, AWS profile and region, domain,
Cognito domain prefix (with `autoConfirm`, so new accounts need no emailed code), the photo bucket
(`fileBuckets.photos`), `access` and theme colors.

`"access": { "restricted": true }` means only people an admin approves can use the site; strangers get
nothing, not even the UI or the photos:

- A Lambda@Edge gate (`infra\edge\gate.js`, deployed in us-east-1) runs the sign-in with Cognito's
  sign-in page (which has "Create account"), and serves the site only to the Cognito groups `members`
  and `admins`. Anyone else signed in sees a "waiting for approval" page; the API refuses them too.
- Each new account emails the admins (`infra\lambda\access-request`) a link to
  https://cards.acombs-dev.com/?access, the access page (also Manage access in the profile menu).
  There, admins approve or reject requests, make or unmake admins and remove people; each change
  emails the person and the other admins. Rejecting or removing someone deletes their account, and the
  last admin cannot be removed.
- An email listed in `access.admins` becomes an admin when it signs up (the repository is public, so
  the list is too). `scripts\add-card-admin.ps1` still makes an existing account an admin.
- Mail comes from `no-reply@cards.acombs-dev.com` through SES. Until AWS grants the account
  production access (SES console > Account dashboard > Request production access), SES delivers only
  to verified addresses; `provision.ps1` says when that is so.

`infra\` is a CDK app (TypeScript) with every AWS resource the app runs on: the user pool, client,
sign-in domain and pre-sign-up trigger, the UI, photo and deploy buckets, the API's function, `live`
alias and function URL, the distribution and its Route 53 records, and the role GitHub Actions
deploys with. `scripts\provision.ps1` deploys it; the scripts' logs go to `logs\` (git-ignored), and
the Cognito IDs to `config\cognito-pool.json` (git-ignored).

GitHub Actions (`.github/workflows/ci.yml`) builds and tests the UI, the API and the infra code on
every push to `main` and every pull request, and checks the theme palettes match `project.json`.
Pushes to `main` that pass then deploy the UI and the API code, and give the Cognito sign-in page the
theme colors. To deploy without pushing, run the workflow from the repository's Actions tab (CI >
Run workflow). The deploy never changes the stack or the function's settings, so no secrets are
stored in GitHub; after changing `.env`, `project.json` or `infra\`, run `scripts\provision.ps1` again.

## Set up

The app was created from `template-0`; make further sites from that template, not from this
one. This one is independent of it.

1. `scripts\provision.ps1` - the GitHub repository's deploy role, the stack, the UI's settings, the
   database migrations and the first deploy
2. `scripts\add-card-admin.ps1 -Email <your sign-in email>` - lets that account edit the cards; sign
   out and back in afterwards
3. `scripts\start-all.ps1` - theme palettes, build, tests, and the app at http://localhost:4200/

To add cards, put PSA's photo downloads in `photos\` (git-ignored), run
`scripts\upload-card-photos.ps1`, add a row per card to `<app>-api\db\migrations\002-cards.sql`, and
run `scripts\apply-migrations.ps1`. The migration only adds cards that are missing; correct an existing
card's details in the app, with the pencil button an admin sees under each card.

Ungraded cards are added, edited and deleted in the app instead, under a sport's All cards in the side menu (admins only). To give one
photos, name them `ungraded-<id>-front.jpg` and `ungraded-<id>-back.jpg` with the card's ID (the edit
dialog shows the names), put them in `photos\`, run `scripts\upload-card-photos.ps1`, and tick "Photos
uploaded" on the card.

After that, each push to `main` deploys. `scripts\start-all.ps1` builds and tests both apps locally
before starting them.
