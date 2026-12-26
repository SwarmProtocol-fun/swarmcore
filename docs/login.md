# Login

People sign in with an email address or a phone number. There are no passwords and no wallets involved.

[Magic](https://magic.link) emails or texts a 6-digit code, and typing it signs them in. People can write their phone number the way they normally do. If it has no `+` country code, a country picker appears, set to the browser's region.

The browser then posts Magic's token to `/api/auth/verify`. The server checks it, finds or creates the Firebase user with that email or phone, and sets the session cookie. Firebase no longer sends anything, but its user ids are still the account ids, and Firestore rules depend on them. The code is in `SwarmProtocolApp/src/lib/auth/login.ts` (browser) and `magic-admin.ts` (server).

## Setup

1. In the [Magic dashboard](https://dashboard.magic.link), copy both keys of one app into `.env.local` and your host's settings:
   - `NEXT_PUBLIC_MAGIC_PUBLISHABLE_KEY` (`pk_live_…`)
   - `MAGIC_SECRET_KEY` (`sk_live_…`): server only. If Magic answers `LEGACY_SECRET_KEY_RETIRED`, roll the key in the dashboard and use the new one. Never commit it or prefix it with `NEXT_PUBLIC_`.
2. Under **Settings → Allowed Origins & Redirects**, add your domain.
3. For phone login, connect a Twilio account under **Settings → Custom Twilio Configuration**. Magic can't send texts without one. Email needs no extra setup.
4. Under branding, set the app name. It may appear in the messages people get.
5. In the Firebase console, open **Authentication** and click **Get started** if you haven't. Leave **Email/Password** and **Phone** off there: login doesn't use them, and they would be a second way in.

## Accounts created with a wallet

Older accounts are keyed to a wallet address. To let their owner back in, attach an email or phone:

```bash
cd SwarmProtocolApp
node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone>          # dry run
node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone> --apply
```

They keep their orgs, agents and admin role. Whoever controls that email or phone controls the account, so confirm who is asking first. Link before the person signs in with that email or phone: a first sign-in creates a new, separate account.

## Admins

`PLATFORM_ADMIN_WALLETS` and `NEXT_PUBLIC_PLATFORM_ADMIN_WALLETS` take account ids. A signed-in user's id is on `/profile`.
