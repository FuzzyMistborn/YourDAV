# AGENTS.md

Monorepo: `shared` (types) / `server` (Fastify API) / `client` (Vue 3 SPA),
npm workspaces. Package/workspace names are `yourdav` / `@yourdav/*`. YourDAV
is a calendar (CalDAV) and contacts (CardDAV) client in one app, formerly two
projects (YourCal and YourContacts). The DAV server is the sole identity
provider — no local user store.

Verification discipline throughout: features are driven against a real
CalDAV server with curl, not just typechecked. Automated tests
(`npm test` / vitest, run in CI on Node 26) are mostly server-side
(`server/src/**/*.test.ts`: mapper, recurrence, edit scopes, import/export,
bounds, SSRF, privileges, the SQLite store, route handlers). Client tests
cover pure helpers plus the contacts view and event dialogs as mounted
components (`// @vitest-environment happy-dom`, helpers in
`client/src/test/mount.ts`; `@vue/test-utils` is left out on purpose, its
formatter dependency fails `npm audit`). None exercise the CalDAV server's own
RRULE/ETag validation, which is still only checked by hand. The server build
uses `tsconfig.build.json` so compiled tests never reach `dist/` or the image.

## Open items

- **Translation gaps** (see "Translations"): server error messages and
  holiday names are still English.
- **Conflict-handling UX** — built for event edit/delete (`ConflictDialog`) and,
  as of 2026-10, contact edit/delete: a 412 reloads the book and offers
  "Discard my changes" / "Reapply my changes" (or "Delete anyway") against the
  fresh etag, last-write-wins, no field-level merge. A card deleted elsewhere
  also lands there ("deleted elsewhere", OK only): `DavContactStore.getCard`
  throws `ContactNotFoundError` (confirmed with a `HEAD` -- tsdav only says
  "incomplete response"), the PUT route turns it into a 412, and
  `deleteCard` treats a 404 as already done. Browser-tested against Baikal by
  editing the card behind the open editor. Move/copy,
  merge and batch actions have no such dialog: the contacts store reloads the
  affected books on a 412 so a retry sends current etags (a merge conflict also
  closes the dialog, which holds the old cards). **Not covered**: batch
  group changes report only a failed count; event drag/resize conflicts reuse the calendar dialog but only the
  edit-dialog path was driven in a browser.
- **VTODO/task list UI** — deliberately out of scope. `Calendar.supportsTasks`
  is discovered and plumbed through the store layer but has no UI and should
  stay that way. Attendees/attachments are also out of scope.
- **Baikal coverage** — done for share management and recurrence/timezone
  (see "Calendar sharing" and "Timezone handling"). Still
  untested on Baikal: `EXDATE`s written by *other* clients, and the cache-on
  (SQLite sync) path.
- **"Not supported" gaps found in a code sweep (2026-11)** — to revisit:
  - *Custom repeat rules*: `EventEditDialog.vue` shows a disabled "Custom
    (unsupported here)" option for an RRULE it can't parse (`parseRepeat`
    rejects keys outside its allow-list). The rule is preserved on save but
    can't be edited there — the likeliest next feature.
  - *Settings/subscriptions sync* depends on the DAV server accepting a
    PROPPATCH property; otherwise `SettingsUnsupportedError` and the client
    keeps them in browser `localStorage` only (per-browser, not synced).
  - *Notifications* report `'unsupported'` in browsers without the
    Notification API.
  - *Not shown in the editor*: `RDATE;VALUE=PERIOD` (shown on the calendar,
    not editable) and alarms other than a one-off `DISPLAY` alarm before the
    start. Both are kept on save.
  - *RFC 5545 scope*: covers `VEVENT` only (no `VTODO`/`VJOURNAL`/
    `VFREEBUSY` UI) and no scheduling (RFC 5546/6638): `ORGANIZER`/`ATTENDEE`
    are kept and `SEQUENCE` bumped on reschedule, but no invites are sent.
  - Recurring drag/resize (`shift`, scope dialog) is API-verified on Radicale
    and Baikal but not yet driven in a browser.
- **Calendar UI browser coverage** — dark mode on every calendar view and the
  event edit dialog have been driven in a browser. Not yet exercised in one:
  the undo toast, duplicate / copy-paste, the print view, agenda / year views
  and the mini-month, drag/resize paths beyond the edit dialog, the "+more"
  popover, and the FullCalendar v7 views in both themes.
- **Contacts UI** is driven in headless Chromium for login, the combined view,
  create/delete, group rename, selection, move/copy, batch group/delete,
  merge and the CardDAV URL panel (see "Browser testing"), and at the
  API level against Radicale and Baikal (Basic and Digest). Also driven
  (2026-10, against Baikal): the photo file picker (set, saved as `PHOTO`,
  removed on re-edit), `.vcf` import (2 cards) and Export (browser download),
  the edit form beyond create (prefill, nickname/org/birthday edits, the
  bad-date guard disabling Save, raw card checked afterwards), the
  address-format setting (US <-> International in both detail and form), dark
  mode, and nav between the two halves. Still untested: a CalDAV-only server
  (the `hasContacts: false` path is unit-tested only). The emoji icons render
  as boxes only because the headless browser has no emoji font.
- **Contacts: address-book sharing, address-book rename, and automatic
  duplicate detection** are out of scope; create/delete exist, and merging
  is manual (tick exactly two contacts).

## Toolchain pins

**`typescript` is pinned to `^7.0.2`** (dependabot PR #9). Two parts of the
toolchain didn't support TS7:

- **Lint is Oxlint, not ESLint.** typescript-eslint can't load on TS7 (it
  needs the JS API TS 7.0 doesn't have; as of 2026-12 its peer range is still
  `<6.1.0`). `npm run lint` is
  `oxlint --type-aware`, configured in `.oxlintrc.json` (typescript/unicorn/
  oxc/vue plugins, `correctness` category as errors). Type-aware rules run
  through `oxlint-tsgolint`, which is built on typescript-go, so it works on
  TS7. Covers `.ts` and the `<script>` blocks of `.vue` files -- **not** Vue
  template rules. CI runs it before build. The script builds `shared` first:
  its types resolve from `shared/dist`, and without them type-aware rules see
  `error` types and fail. `npm ci` doesn't need `--legacy-peer-deps`.
- **`vue-tsc`** hard-crashes on TS7 (`ERR_PACKAGE_PATH_NOT_EXPORTED` for
  `./lib/tsc`): TS 7.0 ships **no JS API**, and vue-tsc drives the JS
  compiler. Workaround: `client`'s `typescript` devDependency is aliased to
  `npm:typescript@~6.0.3` (nested under `client/node_modules`; the root/server
  TS7 stays hoisted), and `client/scripts/vue-tsc.cjs` calls `vue-tsc`'s
  `run()` with an explicit path to that TS6 `tsc` -- a bare `vue-tsc` is
  hoisted to the root and would resolve TS7 (npm `overrides` can't redirect
  it: `typescript` is a *peer* of vue-tsc). `client`'s `build` is
  `typecheck && vite build`, so CI type-checks the client. Vite never uses
  `tsc`, so TS6 only affects type-checking.

**Keep the alias for now** (checked 2026-12). `vue-tsc` 3.4.1 still crashes
the same way on TS 7.0.2 and 7.1.1-rc. The fix is Vue Language Tools v4
([vuejs/language-tools#6170](https://github.com/vuejs/language-tools/pull/6170),
still a draft, published as `4.0.0-alpha.x`), which **removes `vue-tsc`**: TS
7.1's own `tsc` checks `.vue` files through `@vue/content-mapper`. A trial with
`typescript@7.1.1-rc` + `@vue/content-mapper@4.0.0-alpha.10` type-checked the
client with no source changes and caught planted template and script errors
(editor support not tried).

Switch once TS 7.1 and `@vue/content-mapper` 4.0 are both stable:

1. In `client`, replace the `typescript` alias with TS 7.1 and add
   `@vue/content-mapper`.
2. In `client/tsconfig.json`, set `compilerOptions.noEmit` and add
   `"contentMappers": [{ "package": "@vue/content-mapper", "extensions":
   [".vue"], "options": { "target": 3.5 } }]`.
3. Make `typecheck` `tsc -b --runExternalCode`. The flag lets `tsc` execute
   package code while type-checking.
4. Remove `vue-tsc` and `client/scripts/vue-tsc.cjs`.

**FullCalendar is on v7** (`@fullcalendar/vue3` + its required
`temporal-polyfill` peer). v7 folded the plugins into the framework
package -- `@fullcalendar/vue3/{daygrid,timegrid,interaction,list,multimonth}`
-- so the standalone `@fullcalendar/daygrid` etc. are no longer dependencies.

- Callback types are renamed `*Arg` -> `*Info` and imported from
  `@fullcalendar/vue3`.
- v7 injects no CSS: `CalendarView.vue` imports `skeleton.css` plus the
  classic theme's `theme.css`/`palette.css` and registers
  `classicThemePlugin`.
- Rendered class names are hashed atomics, so `.fc-button` and friends are
  gone. Overrides hang off our own classes attached via `*Class` options
  (`buttonClass`, `dayCellTopInnerClass`, ...; v7 joins them with the
  theme's), and the `--fc-classic-*` palette is remapped onto the app's
  tokens under `:root:root` so dark mode follows `<html data-theme>`
  without FullCalendar's own `colorScheme` option.

## Translations

`vue-i18n`, client only. `client/src/languages.ts` is the registry (native
name, catalog, FullCalendar locale, plural rule, `dir`, regional defaults for
week start / clock / address format); `client/src/i18n.ts` is the runtime.

- **Adding a language:** copy `locales/en.json` to `locales/<code>.json`,
  translate, and add a registry entry. `locales/catalogs.test.ts` checks keys,
  `{placeholders}` and plural-form counts. Non-English catalogs load lazily.
- No string concatenation: grammar-dependent messages have one key per
  variant. Date patterns are catalog entries (`datetime.*`).
- Two-letter weekday labels come from `weekdayAbbrev.*`, not truncated `Intl`
  names (ambiguous in Arabic, Vietnamese, Hebrew and others).
- Use `currentLocale()` for `Intl` / `localeCompare`. A luxon `DateTime` keeps
  the locale it was created with, so apply `setLocale(currentLocale())` when
  formatting one that outlives a language switch.
- The language setting is `app.language` in localStorage; `auto` follows
  `navigator.languages`. Regional defaults apply only to unset settings, and a
  mid-session language switch doesn't re-apply them until a reload.
- The sidebar is 256px: let button rows wrap (`flex-wrap`) rather than adding
  per-language CSS, and keep placeholders short.
- RTL: `dir` is set, but the CSS has had no logical-properties pass.

## Dev CalDAV servers (no Docker on this host)

Both `.dev-radicale/` and `.dev-baikal/` are git-untracked scratch state.

### Radicale (3.8.3)

```
python3 -m venv .dev-radicale/venv
.dev-radicale/venv/bin/pip install radicale bcrypt
.dev-radicale/venv/bin/python -m radicale --config .dev-radicale/config/config
```

Binds `127.0.0.1:5232`, serves DAV at the root. htpasswd auth
(`.dev-radicale/config/users`), filesystem storage under
`.dev-radicale/data/`. A calendar must be created per user with a raw
`MKCALENDAR` (Radicale doesn't auto-create one).

Sharing config (git-untracked): a `[rights]` section (custom `from_file`
rights reimplementing `owner_only` for every user) and a `[sharing]` section
(`type = files`, `collection_by_map = true`, `permit_create_map = true`, db
under `.dev-radicale/data/collection-db/`). Users: `testuser`/`testuser`,
`shareduser`/`shareduser`.

Reusable fixtures — two fully-accepted map shares from `testuser` to
`shareduser`: Personal at `/shareduser/testuser-personal/`, Work at
`/shareduser/testuser-work-pending/` (the `-pending` is a stale label). Both
`Permissions: "rw"`. If sharing/rights behavior looks wrong, check
`.dev-radicale/config/rights` and `[sharing]` first.

### Self-signed TLS (`DAV_INSECURE_TLS`)

`DAV_INSECURE_TLS=true` skips TLS certificate verification for requests to the
DAV server only (`server/src/dav/tls.ts`, an undici `Agent` with
`rejectUnauthorized: false`, used by every fetch in `dav/auth.ts`).
Subscription feeds (`dav/ssrf.ts`) are unaffected. It logs a startup warning;
it's a development aid, not for production. Verified (2026-10) against
Radicale over TLS: login 401s without the flag and 201s with it. To repeat:
copy `.dev-radicale/config/config` to a scratch file, add `ssl = True`,
`certificate = <pem>` and `key = <pem>` under `[server]` (note: `key`, not
`certificate_key`) on another port, generate a cert with
`openssl req -x509 -newkey rsa:2048 -nodes ...`, and log in with
`serverUrl` `https://127.0.0.1:<port>`. `SESSION_SECRET` must be 64 hex chars.
Not covered by an automated test (needs a live TLS server).

### Baikal (0.13.0)

Needs PHP with `mbstring`, `xml`/`dom`/`simplexml`, `pdo_sqlite` (PHP 8.3 here
has all of them). Baikal is installed and configured under
`.dev-baikal/baikal/` -- just start it (it isn't left running):

```
php -S 127.0.0.1:8080 -t .dev-baikal/baikal/html
```

CalDAV base URL for the login form: `http://127.0.0.1:8080/dav.php` (Baikal
serves DAV under `/dav.php`, not the root). Users `testuser`/`testuser` and
`shareduser`/`shareduser` (email `shareduser@example.com`) exist; admin is
`admin`/`bAikalAdmin1!`. Baikal auto-creates one calendar per user.

`dav_auth_type` defaults to `Basic`; flip it to `Digest` in
`.dev-baikal/baikal/config/baikal.yaml` and restart `php -S` to test Digest
(both users have a stored `users.digesta1` hash). The `php -S` access log
prints one `[status]: METHOD /path` line per request, which is the easiest way
to count round trips / 401s. No `sqlite3` CLI on this host -- use Python's
`sqlite3` module.

Upgrading in place: unzip the new release, copy `config/baikal.yaml` and
`Specific/` over its own, swap it in for `baikal/`, restart `php -S`, then open
`/admin/install/` and press "Start upgrade" (or GET
`/admin/install/index.php?upgradeConfirmed=true`). 0.11.1 -> 0.13.0 only
touched the `calendarinstances` table. Radicale: `.dev-radicale/venv/bin/python
-m pip install -U radicale` (the venv's `pip` script has a stale shebang from
the old directory name; use `python -m pip`).

Install from scratch (only if `.dev-baikal/` is gone):

```
curl -sL -o .dev-baikal/baikal.zip \
  https://github.com/sabre-io/Baikal/releases/download/0.13.0/baikal-0.13.0.zip
unzip -q .dev-baikal/baikal.zip -d .dev-baikal && rm .dev-baikal/baikal.zip
```

`vendor/` ships prebuilt (no `composer install`). First run needs the
install wizard at `/admin/install/` — a multi-step form, scriptable via
curl (grab `PHPSESSID` + `CSRF_TOKEN` from each GET, POST each step).
**Gotcha**: the wizard's hidden `refreshed` field must stay `0` on a real
submit; `refreshed=1` silently re-renders the empty form instead of
persisting. Config lands in `.dev-baikal/baikal/config/baikal.yaml`, db in
`.dev-baikal/baikal/Specific/db/db.sqlite`. Users are created via
`/admin/?/users/new/1/` (same CSRF pattern). `baikal.yaml`'s `sqlite_file` is
an absolute path and goes stale if the checkout directory is renamed (Baikal
then answers "DB folder not writable").

## Editing rule: never rebuild a VEVENT from the form

`buildVeventComponent(uid, fields, base)` must be given the VEVENT being edited
so unmanaged properties and sub-components survive, and leaves unchanged
values as written. `RECURRENCE-ID`/`EXDATE` come from `occurrenceTime`
(same type and zone as `DTSTART`), and dates are added with `addTime`, since
ical.js doesn't write `TZID` itself (`ical/values.ts`).

## RFC 7986

`COLOR` holds a CSS3 colour name; the exact `#rrggbb` the picker chose goes in
`X-YOURDAV-COLOR` (`ical/rfc7986.ts`, which also registers these properties
with ical.js). Supported: `COLOR`, `CONFERENCE` (shown as links), `NAME`/
`COLOR`/`REFRESH-INTERVAL` from feeds (refresh capped at 1h), and `NAME`/
`COLOR`/`UID`/`LAST-MODIFIED` on export. `IMAGE` is kept but never displayed
(loading a remote image tells its host who is reading). `SOURCE`/`URL` aren't
followed.

## API notes: tsdav / ical.js (non-obvious, from `dist/*.d.ts`)

- **`createDAVClient(...)`** (the standalone fn) returns an anonymous
  object type, not the `DAVClient` class. We use `new DAVClient({...});
  await client.login()` (`server/src/dav/client.ts`) because the class
  exposes `.account` after login, which proves the credentials are valid.
- **`client.smartCollectionSync({ detailedResult: true })`** nests the
  arrays under `.objects` (`{ ...collection, objects: { created, updated,
  deleted } }`), not top-level.
- **`smartCollectionSync({ method: 'webdav' })`** throws unless you pass
  `collection.objectMultiGet` — sync-collection REPORT only returns changed
  hrefs+etags, not bodies. Use `objectMultiGet: client.calendarMultiGet.bind(client)`.
- **`ICAL.Event.getOccurrenceDetails(time)`** → `{ item, startDate,
  endDate, recurrenceId }`. Always use the returned `startDate`/`endDate`,
  never `item.startDate` — `item` is the master for non-exception
  occurrences, so `item.startDate` is the *series* start. Easiest mistake
  to reintroduce in `recurrence.ts`.
- Override wiring for expansion: `event.relateException(overrideVevent)`
  per non-master VEVENT sharing a UID, before `.iterator()` /
  `.getOccurrenceDetails()`.
- **`ICAL.Recur.until`** is a plain writable property (`Time | null`), and
  setting it requires also clearing `.count` (no COUNT+UNTIL together). See
  `editScope.ts`'s `truncateRrule()`.
- **ical.js accessors return live references, not snapshots.**
  `getFirstPropertyValue('rrule')` hands back the master's actual `Recur`
  instance — `.clone()` it before mutating anything you also read
  elsewhere in the same function.
- **`updatePropertyWithValue('rrule', string)` silently corrupts the
  value** — ical.js iterates the string char-by-char
  (`RRULE:0=F;1=R;...`). Always `ICAL.Recur.fromString(...)` first. RDATE
  is the same trap: pass a real `ICAL.Time`, never a string. VALARM
  `TRIGGER` is the *exception* — a raw `-PT15M` string round-trips fine as
  an `ICAL.Duration`.
- **`ICAL.Time` zone reassignment**: setting `.zone` relabels without
  converting (14:00 UTC "becomes" 14:00 local). Use `.convertToZone(zone)`.
  For all-day values, build with `ICAL.Time.fromDateString(...)` — no
  JS-Date/timezone round trip.
- **`addPropertyWithValue` doesn't derive `TZID` from the value's zone** —
  only the `startDate`/`endDate` setters do. A zoned `RDATE` was once written
  floating because of this; `buildVeventComponent` now sets the `tzid`
  parameter itself.

## Client layout

`ContactEditor` saves to the contact it was opened for, never to the current
selection, and the contact conflict dialog belongs to `ContactsView` because a
reply can arrive after the pane that sent the request is gone.

The two views only wire things together. Calendar: `components/calendar/`
(`CalendarSidebar`, and `EventDialogs`, which owns the popover, edit/scope/
conflict dialogs, drag/resize, copy/paste and their writes). Contacts:
`components/contacts/` (`ContactSidebar`, `ContactList`, `ContactEditor`,
`ContactDetail`) with `composables/useContactActions.ts` and
`useContactConflict.ts`. `SidebarUser.vue` is shared. Unscoped FullCalendar and
print CSS is in `styles/calendar.css`; rules several contacts components need
are in `styles/contacts-shared.css`, imported by each as a scoped sheet.

## Architecture reminders

- **`CalendarStore`** (`server/src/store/CalendarStore.ts`) is the seam a
  cache/mirror slots into. It includes `getRawObject()` because recurring
  writes need the current ICS before an edit-scope transform runs — a
  mirror must serve this from its local copy or the mirror is pointless.
- **`CalendarObject.href`** is an opaque locator the frontend echoes back
  verbatim on every write (never parse/construct it). It's what lets
  `updateObject`/`deleteObject` work with no server-side state beyond the
  session cookie.
- The frontend does **not** patch its event cache after a write —
  `useEventsStore`'s create/update/delete await the API then refetch the
  visible range. Exception: drag/resize gets optimistic UX from
  FullCalendar's `revert()`.
- `getRawObject()` passes the object's own href as `calendar.url` to
  `fetchCalendarObjects({ calendar: { url: href }, objectUrls: [href] })`.
  Works against Radicale and Baikal.
- A `calendar-query` REPORT against a freshly-written object occasionally
  404s once, then succeeds on retry; the app's polling is retry-tolerant.

## Sessions

`POST/GET/DELETE /api/session`, plus `GET /api/session/config`.
`DAV_SERVER_URL` fixes the DAV server (the login form then has no URL field).
Lifetime configurable via
`SESSION_TTL_DAYS` (default 1; `server/src/config.ts`, days for
readability, converted to seconds), applied to both
`@fastify/secure-session`'s `expiry` (baked into the encrypted payload,
checked every request) and the cookie `maxAge` (`server/src/session.ts`).

**Auth scheme** is auto-detected at login (`dav/auth.ts` `detectAuthMethod`
— one unauthenticated PROPFIND, reads `WWW-Authenticate`) and stored on the
session (`DavContext.authMethod`, absent ⇒ Basic). All CalDAV traffic goes
through `dav/auth.ts` `davFetch`: Basic just attaches the header; Digest
(RFC 2617/7616, MD5/`-sess`/SHA-256, `qop=auth`) does the 401
challenge/response and **caches the negotiated challenge per credentials +
origin** (sha256 of origin/username/password, 10-minute idle TTL), reusing
it with an incrementing `nc`, so a Digest request normally costs one round
trip. A refused cached nonce (stale, expired, server lost its nonce state) is
dropped and renegotiated **exactly once** from that 401's own challenge; if
the renegotiated one is refused too, that's a `DavAuthError`, never another
retry. `-sess` algorithms keep the entry's cnonce fixed. The cache is keyed
on the password (not just origin) because a per-origin cache let a nonce
left over from a failed login cause an unrecoverable 401 loop. Without a
cached challenge it falls back to the handshake: a bodyless probe for
body-optional methods, else the real request unauthenticated first. It's
wired in as tsdav's `fetch` override and used directly by the raw
sharing/PROPPATCH fetches.

Baikal (sabre) appears not to expire nonces, so the refused-cached-nonce path
is covered only by unit tests (`dav/auth.test.ts`), not by a real server.
(Each Baikal listing also sends one `POST` it answers 501 -- the
Radicale-only `/.sharing/v1/map/list` lookup; wasted but harmless.)

**`createClient` uses tsdav's `authMethod: 'Custom'`** with an
`authFunction` returning no headers. tsdav ≥ 2.4.0 has its own Digest support
and, with `'Basic'`/`'Digest'`, wraps the `fetch` override in it -- which
retried rejected credentials on top of `davFetch`. With `'Custom'`, `davFetch`
is the only auth layer. Letting tsdav do Digest was tried and rejected: it
can't cover the raw calls (tsdav doesn't export its Digest fetch), its auth
failures are untyped errors, and it would mean two Digest implementations.

**Rejected credentials mid-session** (password changed, account
disabled): `davFetch` throws `DavAuthError` when an authenticated request
still gets a 401 (or a Digest session gets a 401 with no Digest
challenge). `createClient` rethrows it from `login()` too -- tsdav's
discovery swallows fetch errors and would otherwise surface a generic
"cannot find principalUrl". The app error handler (`index.ts`, no unit test
-- it builds the app inline) maps it to a **401** `dav_auth_failed`, evicts
the cached client and deletes the app session, so the client's
`SESSION_EXPIRED_EVENT` fires and a reload doesn't land back on a dead
session. Verified against Digest Baikal (including parallel and stale-cookie
requests) and Basic Radicale.

Digest is verified end-to-end against Baikal 0.11.1 with
`dav_auth_type: Digest` (login, calendar discovery, event create/fetch/delete,
raw PROPFIND privilege-set, raw PROPPATCH rename).

Client handles mid-tab expiry: `api.ts`'s `request()` dispatches a
`SESSION_EXPIRED_EVENT` on any non-`/session` 401; `App.vue` clears the
store and routes to `/login?expired=1`, where `LoginView.vue` shows a
"session expired" message.

## Pitfalls found the hard way

These don't fail loudly — curl alone wouldn't catch some of them.

- **SSRF / credential leak via `calendarId`.** `assertHrefSameHost()`
  guards `href`, but `calendarId` also `decodeId()`s to a client-controlled
  URL — a forged `:id` could make `getEvents` / `createObject` /
  `syncCalendar` send Basic-auth credentials off-host. Each asserts right
  after `decodeId()` (`DavCalendarStore.ts`), and a global `setErrorHandler`
  maps `DisallowedHostError` → 403. Do the same for any new store method that
  decodes an id.
- **`RECURRENCE-ID` value type** must follow the *master's* DTSTART type
  (`masterIsAllDay()`), not the edit's new `fields.allDay`.
- **All-day events**: build with `ICAL.Time.fromDateString()`; setting
  `.isDate = true` after the fact yields a floating `DTSTART` that reads back
  as timed.
- **`crypto.randomUUID()` is `undefined` over plain HTTP + a non-`localhost`
  host.** Client IDs use a `generateId()` fallback; check for secure-context
  APIs before adding any other client-side `crypto.*` call.
- **`parseIcalUntil()`** must use the event's own zone, not `.toLocal()`, or a
  recurring `UNTIL` shows (and re-saves) off by a day.
- **`reloadLastRange(calendarIds?)`** refetches only the touched calendar(s)
  (source + destination on a cross-calendar move) so a single-event write
  doesn't bypass the 30s freshness cache for everything. Error-recovery paths
  still do a full refresh. Calendar/subscription toggles are picked up by
  `watch()`es on `enabledCalendarIds` / `enabledSubscriptionIds`.

**General lesson (from the CRITICAL sharing bug below):** "operation A
failed, therefore condition X is false" is not a safe basis for a
destructive fallback B. Confirm X independently first — especially when B
is irreversible and A can fail for many reasons.

## Timezone handling

ical.js registers only `UTC`/`GMT`/`Z` by default — no IANA data.

- `server/src/ical/timezones.ts`: `ensureTimezoneRegistered(tzid)` pulls
  real VTIMEZONE data from `@touch4it/ical-timezones` and registers it on
  first use. `registerEmbeddedTimezones(comp)` handles the read side — a
  raw `new ICAL.Component(ICAL.parse(ics))` does **not** auto-register an
  embedded VTIMEZONE, so this is called at every ICS-parse entry point
  (`icsToCalendarObject`, `expandCalendarObject`, `editScope.ts`'s
  `parseCalendar()`), making reads correct for any server's VTIMEZONE.
- Every VCALENDAR the app writes calls `ICAL.helpers.updateTimezones(comp)`
  before `.toString()`, so a matching VTIMEZONE always travels with the
  event.
- `EventEditDialog.vue` has a timezone picker
  (`Intl.supportedValuesOf('timeZone')`); `EventDetailPopover.vue` shows
  the event's zone when it differs from the viewer's.

Verified: a weekly `America/New_York` series holds 9am wall-clock across
the March DST transition, and (on Baikal) so do `America/Phoenix`,
`Asia/Kolkata`, `BYDAY=2TU`, an override edit and a deleted occurrence
(`EXDATE`, written in UTC). Not tested: a VTIMEZONE authored by a different
server. Events stored with a floating RDATE (an old bug) stay floating until
next saved.

**Floating times** (no `TZID`, no `Z`) leave the server as offsetless strings
(`icalTimeToString`) with `timezone: 'floating'`; `client/src/lib/floatingTime.ts`
places them in the browser's zone as they arrive in `api.ts`, so saving one
pins it to that zone. Server-side range filtering still compares them as UTC.

## Recurrence: known simplifications

- **Editing "all" / "this and future" drops overrides only when the edit
  also toggles all-day-ness** — otherwise overrides are shifted by the
  master's DTSTART delta (`shiftOverride()`) and carried; `applyThisAndFuture`
  also re-keys them onto the new series's UID. No sensible time delta exists
  across a DATE↔DATE-TIME boundary.
- **`All` never takes the opened occurrence's times as the series start.** The
  edit dialog sends `shift` too (`client/src/lib/seriesShift.ts`), measured in
  the new zone, so a zone or all-day change works. An edit that stops the
  repeat sends none, and the event lands where the dialog says. `applyAll`
  carries `EXDATE`s (wall-clock shifted); like overrides, they're dropped on an
  all-day toggle.
- **Drag-and-drop of a recurring occurrence** shows the scope dialog (the
  drag stays on screen until chosen; Cancel or a failed save reverts it).
  `This`/`This and future` send the occurrence's new times as usual. `All`
  sends `UpdateEventInput.shift` (`{ days, milliseconds }`, FullCalendar's
  drop delta) and `applyAll` moves the *master's own* DTSTART by it
  (wall-clock, so DST-safe), keeping `fields`' duration -- `fields` describe
  the dragged occurrence, so using them as the master times would reset the
  series start. Verified (2026-11) against Radicale and Baikal via the
  API. Resizing a recurring occurrence uses the same dialog and the same
  `shift` with a zero delta: `All` keeps the series start and takes the new
  duration from `fields`.
- No separate expansion "horizon" cap — the iterator stops at `range.end`,
  so the requested range is the bound.
- *Ordinal `BYDAY`* and *RDATE* needed no server work beyond `mapper.ts`
  round-tripping the RRULE string / writing RDATE with a real `ICAL.Time`
  (`EventFields.rdate`); ical.js's iterator honors both.

## Search, ICS import, subscriptions

- **Search** -- `POST /api/search` (`server/src/routes/search.ts`; POST
  because feed URLs carry secret tokens), body `{q, tz, from?, to?,
  calendarIds?, subscriptions?}`, answers `{results, failed}`. Substring over
  summary/description/location, capped at 25, current and upcoming first.
  `from`/`to` are calendar dates in the viewer's zone (`onDates`).
  Calendars have two backends:
  - **Cache off (`DavCalendarStore`)** -- `windowSweep`: `getEvents` per
    calendar over -1yr/+2yr, or the picked dates (an open end reaches that
    far from the given one). Scales with calendar count x window.
  - **Cache on (`SqliteCalendarStore.searchEvents`)** -- substring-scans the
    `search_text` blob (`ical/searchText.ts`). **Full history, no window.**
    One hit per stored object: for a recurring event the next matching
    occurrence (on the picked dates, if any), else the latest past one.
    Substring, not FTS5, which would change matching to token-prefix.
    `search_text` is NULL for rows synced before it shipped until their next
    sync -- those just don't match.
  Subscriptions are sent by the client (id + URL, so browser-only lists work)
  and go through the same fetch cache and per-account cap as
  `/api/subscriptions/events` (`ical/subscriptionCache.ts`). A feed that
  fails or takes over 8s is named in `failed`; its fetch carries on. Feeds are
  expanded over at most about 10 years, around today; `feedDates` says when
  that cut a picked range short.
- **ICS import** -- `POST /api/calendars/import/preview` `{ics, calendarId?}`
  then `POST /api/calendars/:id/import` `{ics, include?}` (positions from the
  preview; without it, everything that isn't a duplicate).
  `ical/importIcs.ts` splits the file into one VCALENDAR per source UID
  (master + overrides). **The source UID is kept**, so a later import
  recognises the event; a UID-less event gets a content hash. A duplicate
  (`ical/importDuplicates.ts`) has the same UID as something in the target
  calendar, or the same title, start, end and repeat rule (which catches
  copies imported under fresh UIDs by older releases). Importing one anyway,
  or a server refusing the UID, gets a fresh UID. Only the target calendar is
  checked; the dialog preselects the one named like the file. Partial failure
  doesn't abort. Cap is `MAX_IMPORT_EVENTS` (default 5000); events past it
  are counted in `skipped`, logged, and shown in the dialog.
  Verified (2026-12) on Radicale and Baikal, cache on and off: both accept
  the same UID in two calendars of one account.
  **Future idea (if big imports still bite):** client-side chunked import --
  split the file into batches of whole UID groups (never cut a master from
  its RECURRENCE-ID overrides), POST each in turn with progress, and report a
  combined total.
- **External ICS** (import and subscriptions) is parsed with
  `parseExternalIcs`, which adds the missing `VALUE=DATE` to bare `YYYYMMDD`
  values that ical.js would otherwise mangle.
- **Subscriptions** — `GET /api/subscriptions/events?url=&start=&end=`
  (`server/src/ical/subscription.ts`). Fetches an external
  http(s)/webcal URL server-side, parses like import, returns
  `CalendarObject[]` with a synthetic `sub:<sha256(url)[:16]>` id and a
  constant `'subscription'` etag (read-only by construction). **SSRF
  surface**: gated by `requireSession`; `safeFetchExternal` pins the
  connection to the validated IP (see "Security hardening").
  The subscription **list** (id/name/url/color) is stored on the DAV server
  as a custom property `{https://yourdav.app/ns}yourdav-subscriptions` (JSON)
  on the calendar home (`dav/userSettings.ts`; `GET`/`PUT /api/subscriptions`),
  so it follows the account across browsers/logouts. Verified on Radicale and
  Baikal (owner-only: another user gets 403). `stores/subscriptions.ts`
  keeps localStorage as a mirror and as the sole store when the server
  answers 501; an account with no stored list seeds the server from the
  browser's. Last write wins. Enabled/disabled state is remembered per browser
  (`calendar.subscriptionsEnabled`), not synced.
  **Holiday calendars**: a subscription whose URL is `holidays:<ISO country>`
  is generated locally from `date-holidays` (`ical/holidays.ts`; public + bank
  holidays by default, plus observances (Mother's Day, Valentine's Day, ...)
  for `holidays:<code>?observances`; never the "optional" type; one all-day event per holiday, fed through
  `expandCalendarObject`) instead of fetched. The UI's "Holidays" button
  adds one (`GET /api/subscriptions/holiday-countries` lists countries), so
  persistence, color, toggle and removal come from the subscription list.
  Country level only -- no regions/states. The server otherwise just proxies each URL per request. Events merge into `CalendarView.vue` with
  `editable: false`.
- **Quick add** -- `client/src/lib/quickAdd.ts` (`chrono-node`, loaded on
  first focus) turns "Lunch Friday 12pm" into a title and times, which open
  the create dialog; nothing is saved without it. Times are wall clock in the
  new-event zone (`lib/defaultZone.ts`), not the browser's. No Basque parser
  (falls back to English); locations and repeat rules aren't read.

## Calendar sharing

Shares a calendar between two users on the same CalDAV server. CalDAV
itself (RFC 4791) has no sharing; each backend has its own mechanism, and
**the code must positively confirm which mechanism a share uses before
acting — never infer it from a failed call** (see the CRITICAL bug below).

### Radicale — `/.sharing/v1/map` API

Enabled via the `[sharing]` config section above. A share needs both
sides to `map/enable` + `map/unhide` (owner, then recipient) before it's
live; until then it's inert. Once live the collection is genuinely mounted
under the recipient's principal and shows up through the unmodified
`discoverCalendars()` path.

- All sharing-API paths need a **leading slash** (bare `"testuser/personal/"`
  500s deep in `pathutils.strip_path`).
- `PathOrToken` = the path under the **recipient's** principal
  (`/shareduser/testuser-personal/`); `PathMapped` = the owner's real
  collection. The `Access` check is against the recipient's rights on
  `PathOrToken`, so a path under the owner's principal 403s.
- `Permissions: "rw"` works for write access despite `w` not appearing in
  SHARING.md's vocabulary examples; `"r"` correctly 403s on `PUT`.
- A map-shared calendar's `resourcetype` is **identical** to an owned one
  — no marker. "Shared with me" detection cross-references
  `/.sharing/v1/map/list` (`listRadicaleSharedPaths()`, once per
  `discoverCalendars()`, fails open). Match on `PathOrToken` (the mounted
  path), not `PathMapped` (the owner's path — matches nothing).
- Radicale has no "declined" state — a hidden share is byte-identical to
  one never accepted, so an unsubscribed share reappears as "pending" on
  the next load. Handled client-side (below).
- `TimestampUpdated` is computed from the server's **naive local time**
  minus a naive epoch — it's ~UTC-offset hours off a real Unix timestamp.
  Any comparison against it must use a value sourced from the same clock,
  never `Date.now()`.

### Baikal — CalDAV `cs:share` POST (calendarserver-sharing draft)

Both sharing plugins are unconditionally registered in Baikal 0.11.1
(older GitHub issues saying otherwise are stale).

- Owner POSTs a `cs:share` body to the calendar collection URL, with
  `<cs:set><d:href>` = **`mailto:` + the recipient's registered email**
  (username alone silently creates an invalid invite), plus
  `<cs:read-write/>` or `<cs:read/>`.
- **No accept step** — the invite auto-accepts and mounts immediately at
  `/dav.php/calendars/<recipient>/<uuid>/` with `resourcetype` including
  `cs:shared` (vs `cs:shared-owner` for owned), which tsdav surfaces as
  `cal.resourcetype` containing `shared` — a free "Shared with me" signal.
- Baikal returns `200 OK` even when the recipient can't be resolved, so
  `tryBaikalShare()` **re-fetches `cs:invite` and checks the entry's
  status** before reporting success.
- Once a calendar is shared, Baikal lists the **owner** in `cs:invite` as a
  `cs:user` with an empty `<cs:access/>`; `parseBaikalInvite()` drops
  empty-access entries (unit-tested in `dav/sharing.test.ts`), otherwise a
  token taken from `[0]` points at the owner and update/revoke silently
  no-op (Baikal answers 200). `cs:set` without `cs:common-name` updates an
  existing recipient in place; `cs:remove` removes them.
- XML parser gotcha: `xml-js` (`compact: true`) keys by the literal wire
  tag, and Baikal declares `xmlns:d="DAV:"` *prefixed*, so the href is
  under `'d:href'`, not `'href'`.

Share management (list → update read↔readwrite → revoke) is verified against
Baikal 0.11.1 (Basic) via the sharing routes.

### Renaming shared calendars

Checked against Radicale 3.7.7 / Baikal 0.11.1 and re-checked on 3.8.3 / 0.13.0 (2026-10) with identical results:

- **Recipient rename** is a plain `PROPPATCH displayname` on the recipient's own
  mount, and is private to them on both: the owner's name is untouched.
  `PATCH /api/calendars/:id` therefore allows a name change on a shared
  calendar. Color works the same way (re-checked 2026-10 on Radicale 3.8.3 /
  Baikal 0.13.0: a recipient's `PROPPATCH calendar-color` lands on their own
  mount/instance and the owner's color is untouched), so it is allowed too.
  The sidebar swatch previews via a local override and commits to the server
  on `change`, falling back to the local override if the server refuses.
  Works on read-only shares too.
- **Radicale**: the recipient's name is stored in the share record's
  `Properties` overlay (same place the owner's share-time name goes), and an
  un-overridden share follows the owner's name live. `syncShareDisplayNames()`
  only rewrites a share whose stashed name is absent or still the owner's
  *previous* name (`shareNameFollowsOwner`), otherwise an owner rename would
  clobber the recipient's own name.
- **Baikal**: each shared instance has its own displayname, copied at share
  time. The owner can't PROPPATCH the recipient's instance (403) and the
  recipient can't read the owner's calendar (403), so an owner rename
  **does not reach Baikal recipients** and can't over DAV. Not fixable short of
  re-sharing, which would change the calendar's URL and wipe their own name.
- The client re-reads the calendar list on tab refocus and on the 5-minute
  timer (not just the events), which is how a Radicale recipient sees an owner
  rename without reloading.

### App surface

- `POST /api/calendars/:id/share` (`shareCalendar()` in
  `server/src/dav/sharing.ts`) tries Radicale then Baikal, throws a
  combined `ShareFailedError` → 422 if neither works (never a false
  success). Radicale re-share after an unsubscribe hits a 409 on the
  deterministic `PathOrToken`; handled by looking up and re-enabling the
  existing (hidden) entry.
- `POST /api/calendars/:id/unsubscribe` (recipient) — **CRITICAL bug,
  fixed:** the original "try Radicale `hide`; on any non-success fall back
  to a plain DAV `DELETE`" logic is unsafe. Radicale's map resolver
  forwards `DELETE` to the owner's real collection with no extra
  permission check — a recipient's `DELETE` against their mounted path
  **irreversibly deleted the owner's calendar**. Now: positively
  confirm the calendar is a Radicale map share the current user receives
  (`fetchRadicaleMapList` matching `User` + `PathOrToken`) **first** — if
  so, only `hide` is ever attempted and any failure throws; `DELETE` is
  reached only when the lookup confirms it's *not* a Radicale share.
- `DELETE /api/calendars/:id` (owner) — plain DAV `DELETE`. On Radicale
  this doesn't touch the sharing db, so `deleteRadicaleSharesForPath()`
  runs afterward (best-effort) to `map/delete` any shares pointing at the
  deleted collection, else recipients see a phantom pending invite. Baikal's
  PDO backend already wipes all `calendarinstances` rows on an owner delete.
- `GET /api/sharing/pending` + `POST /api/sharing/pending/accept`
  (`listPendingRadicaleShares()`) — in-app accept flow for the Radicale
  recipient-side enable+unhide step. `fetchShareDisplayName()` PROPFINDs
  the share for a real `displayname` (falls back to the path segment,
  which for app-created calendars is a raw UUID). Baikal returns `[]`.
- `GET/PATCH/DELETE /api/sharing/calendars/:id/shares[/:token]`
  (`server/src/routes/sharing.ts`, owner-only) — list / change-permission
  / revoke. `OwnedShare.token` is base64url-encoded `PathOrToken` /
  `mailto:` href via `idCodec.ts`.
- Client: dismissed-pending state is a `pathOrToken → dismissedAt` map in
  localStorage (`calendar.dismissedPendingShares.v2` — the `.v2` rename
  discards entries corrupted by a pre-fix `Date.now()` clock bug).
  `CalendarList.vue` splits own vs "Shared with me" on `Calendar.isShared`.

**Trust boundary:** the routes check `isShared` before acting: share and
`DELETE` refuse a calendar shared *to* you, and unsubscribe refuses one you
own (its fallback is a plain DAV `DELETE`, which would destroy it).

## Event writes: ordering, moves, permission checks

- `PUT .../events/:uid` compares the request's etag with the stored object
  before writing anything. Writes that take two objects create the new one
  first (`createThen`) and delete it again only if the second write was
  *definitely refused* (412, 403, other 4xx: `wasRefused`). After a timeout or
  5xx the write may have happened and the copy may be the only one left, so it
  stays. Because of that, a
  stale edit leaves no stray copies.
- Changing calendar works for every scope: `this` detaches the occurrence into
  a standalone event (new UID, `EXDATE` on the series, `detachThisOccurrence`);
  `thisAndFuture` creates the new series in the target calendar.
- A "this and following" that starts at the first occurrence is the whole
  series (`coversWholeSeries`/`applyFromFirst`). A partial-scope delete or edit
  without `recurrenceId` is a 400. The client treats a recurring object with no
  `recurrenceId` as the whole series and doesn't ask, so cached search must
  return a real occurrence whenever the series has one (`searchOccurrence`).
  "First occurrence" means the first not excluded (`EXDATE`).
- A write answered without an ETag (Baikal rewriting an event with attendees)
  is followed by a read to learn it. The store hands that copy to `onRewrite`
  so the SQLite cache never pairs the new ETag with the ICS that was sent.
- `ical/iteratorGuard.ts` caps ical.js's iterator, which otherwise loops forever
  on a rule that never matches. Import it wherever a recurrence is iterated.
- `ICAL.helpers.updateTimezones` *moves* a registered VTIMEZONE into the
  calendar: serialize each calendar before running it on the next.
- An etag conflict invalidates the SQLite cache for that calendar, so the
  reload the client then does sees the current object.
- Event writes check writability through `writableCalendarCache.ts` (30s, only
  writable answers are remembered; the CalDAV server still enforces its ACLs,
  and its 403 is passed through). Delete, unsubscribe and share ownership
  checks must **not** use it: a stale `isShared` could destroy an owner's
  calendar.

## Calendar create / rename / delete

`POST /api/calendars` (`MKCALENDAR` via `client.makeCalendar()`, collection
URL is `<calendar-home-set>/<uuid>/`), `PATCH /api/calendars/:id` (raw
PROPPATCH of `d:displayname` / `ca:calendar-color`, tsdav has no wrapper),
`DELETE /api/calendars/:id`. Delete is owner-only (403 if `isShared`);
rename and recolor are allowed on shared calendars (see "Renaming shared
calendars"). `SqliteCalendarStore` write-throughs and patches the cached
row for all three.

## Read-only calendars, color, reminders, export

- **Read-only calendars.** `server/src/dav/privileges.ts`
  `isCalendarReadOnly()` — raw `current-user-privilege-set` PROPFIND per
  calendar (tsdav doesn't request it). A `rw` share recipient gets `read`
  + `write-content` but never a bare `write`, so `readOnly` checks for the
  absence of **both** `write` and `write-content`. Enforced server-side by
  `requireWritableCalendar()` (gates every event-write route, including
  restore and import; 403s before any event write), not just discovered. Client: the New/Edit-event and
  Import dialogs filter their calendar dropdowns to writable calendars
  (keeping the event's current one selectable so it can be moved).
- **Per-event color.** RFC 7986 `COLOR`, a plain string property.
  Flows through `editScope.ts` for free.
- **Reminders (VALARM).** `EventFields.alarms` = `{ minutesBefore }[]`.
  v1 scope: `DISPLAY` action, relative before-start `TRIGGER` only
  (absolute or after-start triggers aren't read back). Stored ICS is
  standard `BEGIN:VALARM` — portable. Delivery is **in-tab only** (explicit
  choice, no service worker/push): `stores/notifications.ts` requests
  `Notification` permission on an explicit button click, schedules
  `setTimeout`s for alarms within 24h, re-arming on every load.
- **ICS export.** `GET /api/calendars/:id/export` (whole calendar over a
  wide default range) and `GET /api/calendars/:id/events/:uid/export`
  (single event). `mergeIcsObjects` in `server/src/ical/exportIcs.ts`.

## Undo toast

Client-only. `client/src/stores/undo.ts` holds a single pending
`{ message, run }` offer with an 8s self-clearing timer (a new offer
replaces any still-pending one); `UndoToast.vue` is mounted once in
`CalendarView.vue`. The delete `ConfirmDialog` is unchanged — the toast is an
*additional* safety net.

Undo is offered on delete (`doDelete`), and for **non-recurring** events on
calendar-move / field-edit via the edit dialog (`doUpdate`,
`offerEditUndo`), and drag / resize (`onEventDrop` / `onEventResize`).

- **Delete is the exception: undo is offered for recurring events too.**
  `doDelete` snapshots the raw ICS (the export route) before deleting, and
  `eventsStore.restoreEvent` posts it to `POST
  /:id/events/:uid/restore`, keeping UID, RRULE, EXDATEs and overrides. After a
  partial-scope delete it removes the rewritten series first. No snapshot, no
  undo offer.
- **Edit/move undo** re-applies the pre-edit `CalendarObject`'s original
  fields (`toFields(before, before.start, before.end)`) against the
  server's *current* etag, looked up via `eventsStore.findEvent` after
  `reloadLastRange` has refreshed the cache. `scope: 'all'` always.
- Recurring edits/moves: no toast — reverting them needs an edit-scope choice.

## SQLite read-cache (`SqliteCalendarStore`)

Enable with `CACHE_ENABLED=true` (default off — `DavCalendarStore` is used
directly otherwise); `SQLITE_PATH` (default `./data/cache.db`) and
`CACHE_SYNC_TTL_MS` (default 30000) also configurable. Has never been enabled
in a real deployment.

Decorator over any `CalendarStore` — reads are cache-first with TTL-gated
sync, writes are write-through then reflected into the cache. Supporting
code in `server/src/store/sqlite/{db,schema,userKey}.ts`. Cache key is
`sha256(baseUrl + username)` — the password is never persisted. Tables use
`STRICT`.

Verified: cold-cache correctness, write-then-read consistency, TTL-bounded
staleness on out-of-band writes, and the 412 + recurring edit-scope tests
re-passing through the cached path (including the `getRawObject` cache-hit).
**Out of scope**: cross-device invalidation beyond the TTL, background sync
workers, pre-expanded occurrence caching, cache eviction.

## Settings, theme, auto-refresh

- `SettingsDialog.vue` (⚙️ next to sign-out) holds all preferences. They are
  client-only in `client/src/stores/settings.ts`, one localStorage key each
  (the language key lives in `i18n.ts`). `calendarSortOrder` (`'server' |
  'name-asc' | 'name-desc'`) is applied through `lib/calendarSort.ts` (and to
  the subscription list) without touching `store.calendars`' order (CalDAV has
  no ordering property). View options (`weekends`, `weekNumbers`,
  `nowIndicator`, `scrollTime`) feed straight into `calendarOptions` in
  `CalendarView.vue`. "Default event length" only affects the "New event"
  button; "Default reminder" seeds `form.reminders` in `EventEditDialog.vue`
  for a brand-new event only, never an edit or duplicate/paste. Reminder
  presets are shared via `client/src/lib/reminders.ts`.
- `calendar.defaultVisibleCalendarIds` is in `ACCOUNT_SCOPED_KEYS`
  (`lib/accountStorage.ts`): it's a whitelist of calendar ids, so left behind
  on logout it would hide every calendar of the next user on that browser.
- **Theme** — `Theme = 'auto' | 'light' | 'dark'`. The store resolves it
  (`'auto'` via a live `matchMedia('(prefers-color-scheme: dark)')`
  listener) onto `<html data-theme="light|dark">`; `App.vue` instantiates it
  so the login page is themed too. An inline script in `client/index.html`
  does the same resolution before first paint to avoid a light flash --
  **keep the two in sync**. `base.css` redefines the `--color-*` /
  `--shadow-*` tokens under `:root[data-theme='dark']`, inside
  `@media screen` so printing always uses the light tokens. FullCalendar
  follows through the `--fc-*` → token mapping in `styles/calendar.css`.
- **Auto-refresh** — `CalendarView.vue` calls `loadVisibleRange()` when the
  tab becomes visible again and every 5 min while visible
  (`AUTO_REFRESH_MS`). Non-forced, so `eventsStore`'s 30s `FRESH_MS` window
  dedupes it. The calendar *list* is re-fetched at the same time, so renames
  and new shares show up without a reload. A failed background load doesn't overwrite
  an error banner that's already showing.

## Views, duplicate/paste, print

Client-only, mostly in `CalendarView.vue` and `EventDialogs.vue`.

- **Agenda** (custom `listUpcoming` view) is a `type: 'list'` view whose
  `visibleRange` always starts today and runs a year out, regardless of
  prev/next navigation. `onDatesSet` records the view type in
  `currentViewType`; while it's `listUpcoming`, `fullCalendarEvents` sorts by
  start and caps the list at `LIST_UPCOMING_MAX_EVENTS` (100). **Year** is
  `multiMonthYear`.
- **Mini-month** — `components/MiniMonth.vue`, luxon-only (no second
  FullCalendar instance). Follows the main calendar via `focusDate`
  (`onDatesSet` records `arg.view.currentStart`, not `arg.start`, which
  includes a month grid's leading days) but can be paged independently.
- **Duplicate** — no new API; a duplicate is a pre-filled create.
  `EventEditDialog.vue` takes an optional `template?: CalendarObject` and
  seeds the content fields from it (`source = props.event ?? props.template`);
  `props.event` alone still drives `isEditing`. `requestDuplicate()` opens it
  directly for non-recurring events; recurring ones first show
  `DuplicateScopeDialog.vue` (one-off vs whole series;
  `duplicateTemplateObject` strips `rrule/rdate/isRecurring/recurrenceId` for
  'single').
- **Copy-paste** — `stores/clipboard.ts` holds one `CalendarObject` in memory
  (no OS clipboard). A window `keydown` handler does Ctrl/⌘-C (detail popover
  open, outside inputs) and Ctrl/⌘-V (opens the pre-filled create dialog).
  Paste always lands as a one-off.
- **Print** — no dedicated route. FullCalendar's own markup prints badly, so a
  static `components/PrintView.vue` is always mounted (hidden on screen) and
  swapped in by `@media print` rules. It is driven by `printContext`, kept
  current from `onDatesSet`, so the sidebar button (`window.print()`) and
  Ctrl/⌘-P behave the same with no JS timing (Firefox doesn't reliably flush a
  reactive change during `beforeprint`).

## External access

The Vite proxy must keep the browser's `Host` header (`changeOrigin: false` in
`client/vite.config.ts`); `originCheck.ts` rejects writes otherwise.

Start the client dev server with `vite --host 0.0.0.0` (not the bare
`vite` in the `dev` script) to reach it from another LAN device
(`http://192.168.10.50:5173`). The API server already binds `0.0.0.0`.
This is plain HTTP, no auth/firewall in front — trusted-LAN only. Plain
HTTP on a non-`localhost` host also disables secure-context browser APIs
(see `crypto.randomUUID()` above).

## Docker packaging

Single image (`Dockerfile` at repo root) — `server/src/index.ts` already
serves `client/dist` via `@fastify/static`, so there's no second server.

- Multi-stage: `build` stage has `python3`/`make`/`g++` (for
  `better-sqlite3`'s native addon), runs `npm run build` (shared → server
  → client) then `npm prune --omit=dev`; `runtime` stage copies only
  `node_modules`, each workspace's `package.json` + `dist`, and
  `client/dist`.
- Depends on the npm-workspaces symlink layout:
  `node_modules/@yourdav/{shared,server,client}` are relative symlinks, so
  copying `node_modules` verbatim + recreating each `package.json`+`dist`
  at the same relative path makes them resolve without carrying `src/`.
  `client/package.json` is deliberately not copied.
- `docker-compose.yml` passes the server's env vars through, requires
  `SESSION_SECRET` (`openssl rand -hex 32`, decoded as raw 32-byte key
  material) and mounts a named volume at `/app/data`.
- `docker-entrypoint.sh` starts as root only to `chown` `/app/data` (volumes
  from older releases are root-owned), then runs the server as `node` via
  `setpriv`. A custom `SQLITE_PATH` outside `/app/data` is not chowned.
- `HEALTHCHECK` calls `GET /api/health` (no auth, doesn't touch the DAV
  server). `SIGTERM`/`SIGINT` close the server, with an 8s fallback exit.
- **Gotcha, not fixed:** the Dockerfile sets `NODE_ENV=production`, which
  makes `session.ts` mark the cookie `Secure` — a browser won't send it
  over plain HTTP, conflicting with the LAN-IP access pattern above. Any
  deployment past `localhost` needs TLS termination in front, or a
  conscious `NODE_ENV` override.
- CI (`docker-publish.yml`) builds amd64 and arm64 natively and publishes to
  GHCR. **Every push to `main` moves `latest`**; `v*.*.*` tags publish version
  tags. A green build doesn't show the image runs, and none has been run on
  this host.

The running release shows as "Version …" in the settings dialog footer
(`SessionInfo.version`, from `config.version`): the `APP_VERSION` env var,
baked in by the Dockerfile build arg (CI passes the git tag for tag builds,
`dev` for `main`/dispatch builds; unset also means `dev`). There's no `.git`
in the image, so it can't come from `git describe`.

## CardDAV contacts

Merged in from the separate YourContacts project. The shell (app switcher,
`/contacts` route, master-detail layout, address-book sidebar, per-book client
cache) came from PR #68 by BladeWDR; the data layer is YourContacts' and
replaced that PR's ical.js-based one. Verified with curl against real
Radicale 3.x and Baikal 0.11.1, and browser-tested (see Open items).

- **One session, two protocols.** `createClient(ctx, 'caldav' | 'carddav')` in
  `server/src/dav/client.ts` keeps one cached tsdav client per account *and*
  account type (the type is part of the cache key — without it the two would
  collide); `evictClient` clears both. Contacts always use `'carddav'`.
- **`SessionInfo.hasContacts`** is set at login and on whoami from
  `supportsContacts()` (`dav/discovery.ts`), a CardDAV discovery probe that
  never throws and is cached per account for ten minutes. When false the
  switcher omits the Contacts tab and the router bounces `/contacts`.
- **API** (`server/src/routes/addressbooks.ts`, mounted at `/api/addressbooks`):
  `GET /` and `POST /` (create), `DELETE /:id`, `GET|POST|PUT|DELETE
  /:id/contacts`, `POST /:id/contacts/transfer` (move/copy to another book),
  `GET /:id/photo`, `GET /:id/export`, `POST /:id/import`,
  `POST /:id/groups/rename`, `POST /:id/groups/members` (add/remove one group
  on many contacts). `AddressBook.url` is the collection's CardDAV URL.
  Writes check the address book is discovered and not read-only
  (`writable()`); address-book delete is refused (404) for any id that is not
  a discovered address book.
- **Store** (`store/DavContactStore.ts`, no SQLite cache — contacts always go
  straight to the server): `readOnly` comes from the WebDAV ACL via
  `isCollectionReadOnly`, shared with calendars. Every card href must sit inside
  its address book's path (`hrefInBook`, segment-boundary check) and
  throws `ForbiddenError` (-> 403) otherwise. Updates re-fetch the server's card
  and send `If-Match`; a stale etag is a 412.

### Verified against Baikal 0.11.1

Driven through the app's API with curl, once under Basic and once under
Digest: login and CardDAV discovery (`/dav.php/`, default book `Default
Address Book`), ACL-derived `readOnly: false`, contact create with photo,
list, photo endpoint (`image/png`, `nosniff`), no-op edit of an Apple-style
card (ORG, TYPE params, X-*/IMPP/PRODID kept), stale etag -> 412, `.vcf`
export and re-import (UID dedupe, content-hash UID for UID-less cards), group
rename, address-book create (extended `MKCOL`) and delete, delete of an
undiscovered id -> 404, card href outside the book -> 403.

Not covered on Baikal: a read-only address book (Baikal does not share address
books) and write conflicts from a second client. Changing `dav_auth_type` under
a live session makes the stored auth method stale: the server rejects it and
the app ends the session with a 401, which is the intended behaviour.

### vCard handling (important)

- `server/src/vcard/` is a hand-written line parser, **not** ical.js. PR #68's
  ical.js version was tested and rewrote untouched data on every edit:
  `BDAY;VALUE=date:1990-05-17` became `BDAY;VALUE=DATE:19900517`, `GEO:geo:1,2`
  became `geo:1\,2` (corrupting the URI), `TYPE=CELL,VOICE` became one quoted
  `TYPE="CELL, VOICE"`, `PREF=`/`VALUE=` parameters were dropped, and an Apple
  `item1.X-ABLabel` was orphaned from its `item1.EMAIL`.
- Edits regenerate only the managed properties (FN, N, NICKNAME, ORG, TITLE,
  EMAIL, TEL, URL, ADR, BDAY, ANNIVERSARY, NOTE, CATEGORIES, PHOTO); every other
  line (X-*, PRODID, IMPP, KIND, GEO, ...) is kept byte-for-byte. VERSION is
  retained (3.0 or 4.0); new cards are 3.0. `REV` is refreshed.
- ORG is structured (company;department) but edited as one flat string, so the
  stored ORG line is kept verbatim unless its text changes.
- Apple-style groups (`item1.EMAIL` + `item1.X-ABLabel`) are removed together
  when the managed property is regenerated, so a custom label ("Work2") is
  dropped with it rather than left orphaned. Known loss.
- The editor's "display name" field only holds a value when the stored FN differs
  from the one generated from the name parts, so a custom FN ("Mom") survives an
  edit and clearing the field regenerates it.
- Birthdays/anniversaries are plain text (`1990-01-31` or `--01-31` with no
  year) because a date picker would silently clear year-less dates.
- `Contact.href` / `Contact.id` are opaque locators the client echoes back.
  Import dedupes by UID; cards with no UID get a content-hash UID so
  re-importing is idempotent.

### Moving, copying, batch edits and merging

- **Transfer** (`/:id/contacts/transfer`): a copy gets a new UID so the two
  cards stay distinct, a move keeps it. A move is create-then-delete and
  removes the new card again if deleting the original fails, so a contact is
  never left in both books. Copying out of a read-only book is allowed; moving
  out of one is not.
- **Group membership** (`/:id/groups/members`, `editCategories()` in
  `vcard/card.ts`) edits only the CATEGORIES line(s), like group rename, so a
  batch "add to group" doesn't renormalise every card the way a full update
  would. Capped at 200 contacts per request; the client chunks.
- **Merge** is client-composed: `MergeDialog.vue` builds a `ContactInput` from
  the user's choices and the store updates the kept card (so its UID, href and
  unmanaged properties survive) then deletes the other. Shared phone/email/URL/
  address entries are folded by a normalised key. Unmanaged properties of the
  *deleted* card are not carried over (the dialog says so). A photo taken from
  the other card is fetched and re-encoded client-side.

### Client

- `stores/contacts.ts` keeps contacts per address book with a 30s freshness
  window and stale-while-revalidate, remembers the active book in
  `localStorage` (`yourdav:active-address-book`, cleared on logout). The active
  book is an address-book id or `ALL_BOOKS` (`'all'`), the combined view, which
  is the default when there are two or more books. A remembered book that no
  longer exists falls back to the combined view (or the only book).
  Search, group filter and sort are client-side. Sort is by family then given
  name (or given then family, per the `contacts.sortOrder` setting); empty name
  parts are dropped from the key so single-name contacts don't sort first.
  The store also holds the
  checked set for batch actions and the move/copy/merge/batch operations.
- **Popovers and pointer events.** Menus (`BookMenu`, `GroupMenu`) are
  teleported to `<body>` and `position: fixed` via `lib/popover.ts`, so the
  list pane's overflow can't clip them. When hiding something with
  `opacity: 0`, also set `pointer-events: none`: a transparent element still
  catches clicks, and one with opacity < 1 paints above plain siblings. This
  broke group rename once (the faded-out count sat on top of the rename button).
- The address format preference (US / international) lives in the
  localStorage-backed `stores/settings.ts` like every other preference —
  YourContacts' server-side per-account settings were not carried over.

## Browser testing (headless Chromium, no root needed)

There is no browser on the dev host, but Playwright's headless shell works if
its system libraries are unpacked privately (all outside the repo):

```
mkdir pw && cd pw && npm init -y && npm i playwright-core
npx playwright-core install chromium          # ~120 MB into ~/.cache/ms-playwright
mkdir debs syslibs && cd debs
apt-get download libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libasound2t64 libatspi2.0-0t64
for d in *.deb; do dpkg -x $d ../syslibs; done
export LD_LIBRARY_PATH=$PWD/../syslibs/usr/lib/x86_64-linux-gnu
```

If `apt-get download` 404s on a package (stale index), ask for the original
release version, e.g. `apt-get download libnss3=2:3.98-1build1` (`apt-cache
policy <pkg>` lists them; the archive refuses directory listings). Run the
app on a spare port against the local Baikal or Radicale, log in through the real login form, and drive it with
real `mouse.down()/up()` pauses: a bare `click()` is fast enough to hide
hover/transition bugs. Verify effects against the raw cards on the DAV server
rather than only the UI. Seed with throwaway contacts and restore them after.

## Security hardening

- **Response headers** (`securityHeaders.ts`): a CSP allowing only same-origin
  scripts plus hashes of the inline scripts in the built `index.html` (computed
  at startup), `nosniff`, `Referrer-Policy`, and `no-store` on `/api`. Framing
  is refused unless `FRAME_ANCESTORS` names the embedding origins. A CSP
  mistake only shows in a real browser, so check the console after adding any
  new external resource.
- **Input shape**: repeated query parameters are rejected (`queryCheck.ts`),
  and event/contact bodies are type-checked (`ical/validate.ts`) so bad input
  is a 400, not a 500.

From an external review of the code:

- **Login host policy is deliberately open.** With `ALLOWED_DAV_HOSTS`
  unset, `POST /api/session` will connect to any `serverUrl` (blind SSRF:
  it only ever answers 401/403/201). Not changed on purpose -- this is a
  generic CalDAV frontend and LAN servers are the main use case, so the
  login path can't use the private-IP-blocking `safeFetchExternal`. The
  mitigation is the allowlist (documented in the README / SECURITY.md).
- **DNS rebinding**: `safeFetchExternal` (`dav/ssrf.ts`) uses `node:http(s)`
  with `guardedLookup` as the socket `lookup`, so the validated addresses
  are the ones connected to; hostname is untouched (SNI/Host fine). Literal
  IPs skip DNS and are checked up front. No `Accept-Encoding` is sent, so
  feeds arrive uncompressed.
- **LAN subscription feeds**: `ALLOW_PRIVATE_SUBSCRIPTIONS=true` permits
  RFC1918/CGNAT/ULA targets (loopback + link-local stay blocked).
  `ALLOWED_SUBSCRIPTION_PRIVATE_HOSTS`
  (comma-separated, exact hostname/IP) exempts named hosts from the
  private-address block in `safeFetchExternal` (e.g. a LAN Sonarr iCal
  feed). Default empty = everything private stays blocked.
- **Timeouts**: `OUTBOUND_TIMEOUT_MS` (default 30s) bounds every outbound
  request -- `safeFetchExternal` (whole exchange incl. body), `davFetch`
  and `detectAuthMethod` via `dav/timeout.ts`.
- **Login throttling**: `@fastify/rate-limit` on `POST /api/session`
  (`LOGIN_RATE_LIMIT_MAX`/min per IP; needs `TRUST_PROXY=true` behind a
  proxy or every user shares one bucket) plus a 20-concurrent-login cap.
  No per-(server, username) throttle.
- **Subscriptions**: 60s result cache keyed by url+start+end (shared by
  in-flight requests, failures not cached, 100 entries), 4 concurrent
  uncached fetches per account (the rest queue, since the client requests every
  enabled feed at once; 429 only past 200 queued; `holidays:` URLs are
  generated locally and exempt), range capped at 800 days.
- **Origin check** (`originCheck.ts`) on non-GET requests; missing Origin is
  allowed. The global error handler returns a generic 500 for anything that
  isn't a Fastify 4xx.
- **Known/accepted**: the CalDAV password lives in the encrypted session
  cookie and the in-memory DAV client cache -- inherent to proxying CalDAV
  auth with no local user store.
