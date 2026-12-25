# Release setup

One-time setup for the release pipeline in `.github/workflows/release.yml`, followed by the steps for each release. Store-specific answers for the dashboards are in `store/`.

The pipeline is built so that no single stolen secret is enough to ship a malicious update:

- Store credentials sit in the `stores` environment, which needs your approval for every run.
- The Chrome Web Store accepts only packages signed with a key that never leaves GitHub's secret store and your offline backup.
- Google access uses short-lived tokens tied to this repository and that environment, so there is no Google key to steal.

## 1. Accounts

Do this first. Store accounts are what attackers go after.

- Turn on hardware-key two-factor authentication for GitHub, the Google account that owns the Chrome Web Store publisher, Firefox Add-ons, Microsoft Partner Center and the Apple developer account.
- Chrome Web Store: move the item to a group publisher backed by a Google Group with a second trusted owner, so losing one account does not lose the extension.
- Sign commits and tags (`git config --global gpg.format ssh`, `commit.gpgsign true`, `tag.gpgSign true`) and turn on vigilant mode in GitHub, so unsigned commits under your name stand out.
- Write a recovery plan and keep it in your password manager, next to the secrets it points to. It should cover where each account's 2FA backup codes are, where the offline copy of the CRX signing key is, and the account recovery contacts for Google, Mozilla, Microsoft, Apple and GitHub. You are the only owner of every account and the only reviewer on the `stores` environment, so this plan is what lets someone (or a future you on a new laptop) recover them.

## 2. GitHub repository settings

| Setting | Where | Value |
|---|---|---|
| Release immutability | Settings → General → Releases | On. Published releases and their tags can no longer change. |
| Private vulnerability reporting | Settings → Advanced Security | On (SECURITY.md points reporters to it) |
| Dependabot alerts and security updates, secret scanning, push protection | Settings → Advanced Security | On |
| Allowed actions | Settings → Actions → General | GitHub-owned actions plus `pnpm/action-setup`, `browser-actions/setup-firefox` and `google-github-actions/auth`; require actions to be pinned to a full-length commit SHA |
| Workflow permissions | Settings → Actions → General | Read repository contents; do not allow Actions to create or approve pull requests |
| Tag ruleset | Settings → Rules → Rulesets | Target tags `v*`; restrict creations, updates and deletions; bypass for repository admins only |
| Branch ruleset | Settings → Rules → Rulesets | Target `master`; block force pushes and deletions; require the CI check. Add it after the planned history rewrite has been force-pushed. |

Create the `stores` environment under Settings → Environments:

- Required reviewers: you.
- Deployment branches and tags: tags matching `v*`, plus the branch `master` for credential dry runs.
- Add the secrets below to this environment, not to the repository.

The same settings from the command line, for the ones the API exposes:

```sh
gh api -X PUT repos/joejordan/feed-sanity/immutable-releases
gh api -X PUT repos/joejordan/feed-sanity/private-vulnerability-reporting
gh api -X PUT repos/joejordan/feed-sanity/environments/stores --input - <<'EOF'
{ "reviewers": [{ "type": "User", "id": 997952 }],
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
EOF
gh api -X POST repos/joejordan/feed-sanity/environments/stores/deployment-branch-policies -f name='v*' -f type=tag
gh api -X POST repos/joejordan/feed-sanity/environments/stores/deployment-branch-policies -f name=master -f type=branch
```

## 3. Secrets and variables

Secrets go in the `stores` environment. Variables go at repository level (Settings → Secrets and variables → Actions → Variables), because job conditions are evaluated before an environment's variables load.

| Name | Kind | Value |
|---|---|---|
| `CRX_SIGNING_KEY` | secret | The Chrome upload signing key (PEM), see section 4 |
| `CWS_PUBLISHER_ID` | variable | Chrome Web Store publisher ID |
| `CWS_EXTENSION_ID` | variable | Chrome Web Store item ID. Chrome submission is skipped while it is empty. |
| `CWS_BETA_EXTENSION_ID` | variable | Item ID of the unlisted beta item, see "Beta releases" below |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | variable | `projects/<number>/locations/global/workloadIdentityPools/github/providers/feed-sanity` |
| `CWS_SERVICE_ACCOUNT` | variable | `cws-release@<project>.iam.gserviceaccount.com` |
| `CWS_PUBLISH_IMMEDIATELY` | variable | Leave unset for 1.0.0, so the reviewed version waits for you to press Publish and all stores go live together. Set it to `true` after launch, so later fixes go live as soon as review passes. |
| `AMO_ENABLED` | variable | `true` once the add-on exists on AMO |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | secrets | AMO API key and secret |
| `EDGE_PRODUCT_ID` | variable | Edge product ID. Edge submission is skipped while it is empty. |
| `EDGE_CLIENT_ID`, `EDGE_API_KEY` | secrets | Edge Publish API v1.1 credentials |
| `EDGE_API_KEY_CREATED` | variable | Date the Edge key was created (`YYYY-MM-DD`), for the expiry reminder |
| `ASC_ENABLED` | variable | `true` once the App Store app record exists |
| `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID` | variables | Apple team ID and App Store Connect API key details |
| `ASC_KEY_P8` | secret | The App Store Connect API key file (`AuthKey_<id>.p8`) contents |

## 4. Chrome Web Store

1. Upload the first version by hand in the Developer Dashboard (the API cannot create items) and fill in the Store listing and Privacy tabs from `store/chrome-web-store.md`. Copy the item ID into `CWS_EXTENSION_ID` and your publisher ID into `CWS_PUBLISHER_ID`.

2. Create the upload signing key on a trusted machine:

   ```sh
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out crx-signing-key.pem
   openssl rsa -in crx-signing-key.pem -pubout
   ```

   - Paste the public key under Package → Verified CRX uploads → Opt in.
   - Put the full private key file into the `CRX_SIGNING_KEY` secret.
   - Keep one offline backup, such as a password manager entry or an encrypted USB drive, then delete the working copy. If the key is lost, Chrome Web Store support takes up to a week to replace it.

   The store re-signs accepted uploads with its own key, so the extension ID and your users are unaffected.

3. Set up keyless Google access with Workload Identity Federation (`gcloud`). Use a new project that holds nothing else, so nobody with access to some other project can take over the release account:

   ```sh
   PROJECT=feed-sanity-release   # any globally unique ID
   gcloud projects create "$PROJECT" --name="Feed Sanity release"
   NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
   gcloud services enable chromewebstore.googleapis.com iamcredentials.googleapis.com --project "$PROJECT"
   gcloud iam service-accounts create cws-release --project "$PROJECT"
   gcloud iam workload-identity-pools create github --location=global --project "$PROJECT"
   # Only this repository (by its numeric ID, which survives renames), and only
   # jobs running in the `stores` environment, can get a token.
   gcloud iam workload-identity-pools providers create-oidc feed-sanity \
     --location=global --workload-identity-pool=github --project "$PROJECT" \
     --issuer-uri=https://token.actions.githubusercontent.com \
     --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment' \
     --attribute-condition="assertion.repository_id=='1457103943' && assertion.environment=='stores'"
   gcloud iam service-accounts add-iam-policy-binding "cws-release@$PROJECT.iam.gserviceaccount.com" \
     --project "$PROJECT" --role=roles/iam.workloadIdentityUser \
     --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/1457103943"
   ```

   Then add `cws-release@<project>.iam.gserviceaccount.com` under Account in the Chrome Web Store dashboard, and fill in `GCP_WORKLOAD_IDENTITY_PROVIDER` and `CWS_SERVICE_ACCOUNT`.

## 5. Firefox Add-ons

1. Submit the first version by hand at addons.mozilla.org as a listed add-on using `store/firefox.md`. Upload `feed-sanity-<version>-firefox.zip` and the sources zip, and fill in the listing.
2. Create an API key under Tools → Manage API Keys, and store it as `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`. Set `AMO_ENABLED` to `true`.
3. Reviewer notes go out with every version from `store/firefox/amo-metadata.json`.

## 6. Microsoft Edge Add-ons

1. Submit the first version by hand in Partner Center with the Chrome zip, using `store/edge.md`. Copy the product ID into `EDGE_PRODUCT_ID`.
2. Under Publish API, opt in to the v1.1 API and create credentials. Store them as `EDGE_CLIENT_ID` and `EDGE_API_KEY`, and set `EDGE_API_KEY_CREATED` to today's date. The key expires after 72 days; the reminder workflow opens an issue two weeks before.

## 7. App Store (Safari)

1.0 ships for macOS only. iOS and iPadOS can join later under the same bundle ID as a universal purchase (`build-safari-xcode.mjs --all-platforms`), after the popup has been tested with touch.

1. Register the bundle ID `com.feed-sanity.Feed-Sanity` in the Apple developer account and create the macOS app record in App Store Connect. Both are permanent.
2. Create an App Store Connect API key under Users and Access → Integrations. Xcode's cloud signing, which lets CI sign without a certificate file, needs the Admin role. Store the `.p8` contents as `ASC_KEY_P8`, fill in `ASC_KEY_ID`, `ASC_ISSUER_ID` and `APPLE_TEAM_ID`, and set `ASC_ENABLED` to `true`.
3. Answer App Privacy and the review notes from `store/app-store.md`.

## 8. Check everything before the first release

1. Run `pnpm package && pnpm check:stores` locally to verify every manifest, Safari `APP_STORE_BUILD` omission, clean AMO `sources.zip`, `amo-metadata.json`, and all store graphic dimensions/formats.
2. Run the Release workflow by hand (Actions → Release → Run workflow) with **stores_dry_run** ticked and approve the `stores` deployment. It builds and tests everything, then signs in to each configured store and reports its status, without uploading anything.

## 9. Opera Add-ons (manual)

Opera Add-ons has no public publishing API, so Opera releases are uploaded manually via [addons.opera.com/developer](https://addons.opera.com/developer/) using `.output/feed-sanity-<version>-chrome.zip` and `store/opera.md`. Opera users can also install Feed Sanity directly from the Chrome Web Store.

## Beta releases

Versions below 1.0.0 are betas. Tag `v0.9.0`, `v0.9.1` and so on, and the workflow:

- publishes the GitHub release as a prerelease;
- uploads to the beta Chrome Web Store item instead of the public one, and publishes it as soon as review passes;
- uploads the Mac app to App Store Connect, where the build shows up in TestFlight (App Store submission is always a manual step);
- skips Firefox and Edge, which get stable versions only.

One-time setup: create a second Chrome Web Store item (for example "Feed Sanity Beta") with visibility set to Unlisted, upload the first beta by hand, opt it in to verified uploads with the same public key, and put its ID in `CWS_BETA_EXTENSION_ID`. Share its store link and the TestFlight invite with testers. Keep betas on 0.x: store version numbers can never be reused, and 1.0.0 must stay free for the launch.

## Each release

1. `pnpm version:bump <x.y.z>`, then commit `chore(release): bump version to <x.y.z>`.
2. `git tag -s v<x.y.z> -m v<x.y.z>`, then push the commit and the tag.
3. The workflow builds, checks the rebuild from sources, attests, and publishes the immutable GitHub release.
4. Approve the `stores` and `safari` deployments in the run (one dialog covers both).
5. When the reviews pass, press Publish on the staged Chrome item, so all stores go live together.

If a release has a problem, ship a fix as a new version. No store can roll back, and store version numbers can never be reused.
