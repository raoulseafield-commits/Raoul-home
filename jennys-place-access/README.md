# Jenny's Place gate access control

A web app (installable on any phone) for the gate at Jenny's Place.

| Who | What they do |
| --- | --- |
| **Administrator** | Adds units, creates and removes accounts, registers domestic, garden and maintenance workers and issues their standing codes, sees the full visitor log, ID details and photos, alerts, and the audit log. Sets how long records are kept. |
| **Guard** | For a vehicle: scans the licence disc, scans the driver's licence, then asks for the code. On foot: the code. On the way out asks for the same code; nobody leaves without one, and a visitor who lost theirs gets a new exit code from the resident. Logs visitors without a code and asks the tenant, checks resident number plates, reports incidents, panic button. |
| **Tenant** | Creates access codes for a visitor by car, a walking visitor or a delivery (Uber, Uber Eats, Mr D, courier and so on), approves or refuses visitors waiting at the gate, sees their own unit's history, lists their vehicles. |

## How the gate works

- **Vehicle**: licence disc scan (number plate, make, colour), driver's licence scan (name, ID number, licence number), then the access code. The server refuses a vehicle entry that lacks any of the three. If a barcode cannot be read the guard can type the details; the log then shows "typed in" instead of "scanned".
- **On foot**: the access code. Walking codes cannot be used for a vehicle, and vehicle codes cannot be used on foot.
- **Leaving**: the same code again. Leaving without it needs a written reason, which is logged.
- **Workers**: the administrator registers each worker with their working days. Their code works only on those days, in and out, and stops when the worker is deactivated or a new code is issued.
- The driver's licence barcode is decoded on the guard's phone (`src/scan.ts`); only the name, ID number and licence number are sent to the server, into the administrator-only identity table.

## The resident app

- **Access Codes**: once-off (one visitor, one visit), group (one code for up to 50 guests, each still scanned at the gate) and regular (a standing code for set weekdays, up to a year). Every code is used on the way in and again on the way out.
- **Gate**: answer a visitor who arrived without a code, and give a visitor who lost their code a new one to leave with.
- **Notifications**: when the guard logs a visitor without a code, every resident of that unit who turned notifications on gets one on their phone (Gate or More, "Turn on notifications"). On an iPhone the app must first be added to the Home Screen.
- **Calls from the gate**: the guard taps "Call in the app". Every resident of the unit with the app open sees the call, can talk to the guard, and taps **Grant access** or **Deny**. The guard also has an ordinary phone link for each resident's number.
- **More than one resident per unit**: add each person under People with the same unit. Each has their own sign-in and can make codes, answer the gate and take calls.
- **Contacts**: the guards' numbers (taken from their accounts) and the maintenance, management and emergency numbers the administrator lists under Contact numbers, each with a one-tap Phone button.
- **SOS**: alerts the guard and the administrator with the resident's unit and phone number; the guard answers it.
- **Messages**: notices posted by the administrator.
- **More**: visitor history, vehicles, details and password.

New people get an invitation from the administrator (People, Add a person, Send invitation) with the link, their username and a one-time password.

The logo is `public/logo.svg` (shown on the sign-in screen and in the header) and the home-screen icons are `public/icon.svg`, `icon-192.png` and `icon-512.png`. Replace those files to rebrand.

The administrator keeps a **banned list** of number plates and ID numbers (More, Banned list). The guard is warned the moment a matching licence disc or driver's licence is scanned, and the database refuses to let them in.

## Passes instead of codes

No extra hardware is needed: the guard's phone camera does the checking.

- **Resident pass.** A resident opens Access Codes and taps "Show my resident pass". The guard taps "Scan a resident pass or worker card", scans the QR code, and sees the resident's name, unit and photo. The pass stops working the moment the resident is deactivated, and "Make a new pass" cancels the old one.
- **Worker gate card.** An admin opens Workers, picks a worker and taps "Show gate card", then saves it as a picture to send or print. Scanning it does the same as typing the worker's code, so it only works on the worker's days.
- **Photo check.** An admin adds a photo of each resident (People) and worker (Workers). Only admins and guards can see the photos; the guard compares the photo with the person at the gate.

## Forgotten passwords

- **Residents and guards:** an administrator opens People, picks the person and taps "Reset password". They get a temporary password and must choose their own at next sign-in.
- **Administrators:** under Settings, "If you forget your password" makes eight one-time recovery codes. Keep them somewhere safe that is not the phone. On the sign-in screen, "Forgot your password?" takes the username, one code and a new password. Five wrong tries lock the username for an hour, and every use is in the audit log.
- A second administrator account is a good backup: either administrator can reset the other.

## Security built in

- Nobody can sign themselves up. Only the administrator creates accounts, each with a one-time temporary password that must be replaced at first sign-in.
- Every table has row-level security. Tenants see only their own unit. The guard never sees visitor codes, ID numbers or photos after capture.
- All changes to gate data go through checked database functions; the apps cannot write to the tables directly.
- Visitor codes are single-use, date-limited, and code entry locks after 8 wrong attempts in 10 minutes.
- ID numbers, licence numbers and photos are stored apart from the visitor log. Only the administrator can open them, and every look is recorded.
- Notifications are encrypted for each phone (Web Push). The signing key is made by the server on first use and kept in a table nothing but the server can read. Voice calls go phone to phone (WebRTC) with no relay server, so on some mobile networks the voice may not connect; Grant access and Deny still work.
- Append-only audit log of every gate action and account change. It cannot be edited or deleted, even with the service key.
- Deactivating an account cuts its access immediately.
- POPIA: ID details and photos (licence disc, licence card and the front of the car, taken for vehicle arrivals only) are deleted after 30 days and the visitor log after 365 days by default (the admin can change both).
- Strict browser security headers (CSP, HSTS, no framing) in `vercel.json`. Admin sessions sign out after 15 idle minutes, guard after 12 hours.

## Layout

- `supabase/migrations` database tables, security rules and functions
- `supabase/functions` account management and record purge (server side)
- `src` the app (React + TypeScript, built with Vite)
- `tests/security.test.mjs` 38 checks that each role is refused what it should not do
- `tests/e2e.test.mjs` plays admin, guard and tenant through the whole flow in a real browser

## Run locally

```
npm install
npx supabase start          # needs Docker
npx supabase functions serve &
cp .env.example .env.local  # fill in the local URL and anon key that `supabase start` prints
npm run dev
SB_ANON=<anon key> npm run test:security
npm run test:scan   # licence disc and driver's licence readers
npx supabase db reset && npm run test:e2e
```

## Go live

1. Create a Supabase project, apply the two migrations, deploy the `admin-users` and `purge` functions.
2. Create the first administrator with `supabase/bootstrap_admin.sql`.
3. Deploy to Vercel with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` set.
4. In Supabase Auth settings: turn off "Allow new users to sign up" (a database lock already blocks it; this is a second lock) and set the minimum password length to 10.
