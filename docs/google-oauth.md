# Google OAuth sign-in

TradeWise uses Google OAuth 2.0 Authorization Code with OpenID Connect. The browser never submits user profile claims or an ID token for the API to trust.

## Configuration

Set these variables in the backend environment only:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`

The local example redirect is `http://localhost:3000/api/auth/google/callback`. Production must use the public HTTPS API callback URL. The client ID and secret must both be configured; neither is embedded in the frontend bundle. `CLIENT_ORIGIN` must match the frontend origin that receives the callback.

In Google Cloud Console, create a Web application OAuth client and register the exact value of `GOOGLE_REDIRECT_URI` under **Authorized redirect URIs**. Configure the OAuth consent screen and add test users if the Google app remains in testing mode. A JavaScript origin is not used by this server-side code flow.

Run the project’s normal migration process to apply migration 018 before enabling Google sign-in in an environment. Migration 018 is authored in this repository but has not been executed as part of this implementation. Its down migration removes only pending handoff records/table; it does not remove Google identities or affect existing JWT sessions.

## Lifecycle and security

1. Login and registration pages navigate to the backend OAuth start route.
2. The server issues a short-lived, HttpOnly, SameSite=Lax state cookie. The signed cookie contains random state, nonce, and PKCE verifier values; only the state and S256 challenge are sent to Google.
3. The callback checks the signed cookie and returned state, exchanges the authorization code with the configured redirect URI and PKCE verifier, then uses `google-auth-library` to verify the ID token signature, issuer, expiry and client audience. It also checks the nonce and requires the `email_verified` claim to be boolean `true`.
4. A known Google subject signs into its existing TradeWise user. A verified email that belongs to a different or unlinked TradeWise identity is rejected. There is no automatic account linking. A new Google identity uses the normal user, wallet and opening-ledger creation transaction.
5. The server stores a hash of a random five-minute handoff in `google_oauth_handoffs`. The opaque handoff travels in the callback URL fragment, which the frontend removes before exchanging it. A single conditional delete consumes it, so replay attempts fail. The exchange returns the normal TradeWise JWT response, which the existing client stores in session storage.

OAuth state-cookie lifetime is ten minutes. The client session remains the existing 12-hour bearer JWT session. The OAuth handoff table stores no raw code, Google token, client secret or user profile claims. Expired handoff rows are not proactively purged by this feature; they contain only hashes and user references, and a future bounded cleanup can be added if operational volume requires it.

## Local setup and troubleshooting

Set the variables in the root `.env` used by the API Compose service, then rebuild/start the app using the existing project commands. For local browser development, ensure the frontend reaches the API at `/api` and that `CLIENT_ORIGIN` matches the browser origin exactly. If sign-in reports a redirect URI mismatch, compare the complete callback URL in Google Cloud with `GOOGLE_REDIRECT_URI`, including scheme, host, port, path and trailing slash. If a Google email already belongs to an email/password account, sign in with that method; this flow intentionally does not link it automatically.

No real Google credentials are included in the repository. Automated tests mock the OAuth client and do not contact Google or PostgreSQL.
