# Login

People sign in with an email and password. No crypto wallet, phone number or outside login service is involved.

- **New account:** they choose a password, then enter a 6-digit code we email them.
- **Forgotten password:** the same steps. Every other device is signed out.

Codes work for 10 minutes and allow 5 wrong tries. An address can be sent 10 codes a day.

The code is in `SwarmProtocolApp/src/lib/auth/`. `accounts.ts` keeps accounts in the `logins` collection, with passwords hashed by scrypt. Browsers can't read that collection. Deploy `firestore.rules` before going live.

## Setup: sending the emails

Set these on the server:

```bash
SMTP_URL=smtps://you%40example.com:password@smtp.example.com:465
MAIL_FROM="Swarm Protocol <no-reply@swarmprotocol.fun>"
```

Any mailbox or mail service with SMTP works. Write special characters in the user name and password URL-encoded (`@` is `%40`). `MAIL_FROM` must be an address that mailbox is allowed to send from. In development you can leave `SMTP_URL` out, and codes are printed in the server console.

Until this works in production, nobody can create an account or reset a password.

## Firebase

Firebase no longer handles login, but it is still the database. After login, the server gives the browser a token for reading the database, so Firebase Authentication must stay enabled in the project. No sign-in methods need to be turned on.

## Accounts from before

Accounts that signed in through Firebase with a confirmed email keep their data: "Forgot your password?" gives them a new password here.

Accounts created with a wallet or phone number need an email attached:

```bash
cd SwarmProtocolApp
node --env-file=.env.local scripts/link-login.mjs <account id> <email>          # dry run
node --env-file=.env.local scripts/link-login.mjs <account id> <email> --apply
```

The account id is the wallet address on wallet accounts. They then use "Forgot your password?" to choose a password, and keep their orgs, agents and admin role. Whoever controls that email controls the account, so confirm who is asking first. Link before the person signs up with that email: signing up first creates a new, separate account.

## Admins

`PLATFORM_ADMIN_WALLETS` and `NEXT_PUBLIC_PLATFORM_ADMIN_WALLETS` take account ids. A signed-in user's id is on `/profile`.
