# My Ledger — Technical Documentation

> **The app is called "My Ledger" (renamed 2026-09-22, from "Shared Ledger").** The repo, the
> Supabase schema and the PowerSync app id keep their old names — only the display name changed.
> It lives in **four** places, and all four must agree: `index.html`'s `<title>` and
> `apple-mobile-web-app-title`, `public/manifest.webmanifest`'s `name`/`short_name`, and
> `public/sw.js`'s fallback notification title.
>
> 🚨 **iOS reads the name from the INSTALLED copy**, both for the home-screen label and for the
> "from …" suffix on a push notification. An already-installed phone keeps showing the old name
> until the home-screen icon is deleted and re-added — that is iOS, not a bug here.

Implementation-level reference for `shared-finance-ledger`. README.md stays user-facing; this
document is how it is built, and — more importantly — **why**, because most of the non-obvious
decisions here were paid for with real bugs against real data.

**§1–§35 are the ledger itself, and are byte-for-byte the same subject matter as
`personal-ledger/TECHNICAL.md`**, because the code they describe is byte-identical between the two
live apps. **§36–§44 are the sync layer, which exists only here.**

> Companion documents, outside this repo:
> `Downloads/App Development & Bug Tracking/shared-finance-ledger/` holds `APP-KNOWLEDGE.md` (the
> invariants register), `DATA-MODEL-REVIEW-2026-09-15.md`, `BUILD-PLAN.md`, `OPEN-QUESTIONS.md` and
> the dated PROMPT/UAT files. `DIVERGENCE.md` is in this repo and is enforced by
> `npm run check:divergence`. The Supabase schema, RLS and functions are documented in
> `silver-octo-invention/docs/`.

---

## Table of contents

1. [Architecture overview](#1-architecture-overview)
2. [File structure](#2-file-structure)
3. [The data model](#3-the-data-model)
4. [Persistence and the `LedgerStore` interface](#4-persistence-and-the-ledgerstore-interface)
5. [`LedgerContext` — the mutation surface](#5-ledgercontext--the-mutation-surface)
6. [App shell, viewport and navigation](#6-app-shell-viewport-and-navigation)
7. [Design system](#7-design-system)
8. [Modals, sheets and portals](#8-modals-sheets-and-portals)
9. [The generator contract](#9-the-generator-contract)
10. [Auto-clear](#10-auto-clear)
11. [Occurrence identity and overrides](#11-occurrence-identity-and-overrides)
12. [Effective-dated history](#12-effective-dated-history)
13. [Schedule changes](#13-schedule-changes)
14. [Pay cycles, paydays and the fiscal calendar](#14-pay-cycles-paydays-and-the-fiscal-calendar)
15. [The tax engine](#15-the-tax-engine)
16. [Salary, pensions and the Salary Sorter](#16-salary-pensions-and-the-salary-sorter)
17. [The loan engine](#17-the-loan-engine)
18. [The credit-card engine](#18-the-credit-card-engine)
19. [Pots, savings pots and interest](#19-pots-savings-pots-and-interest)
20. [Transfers](#20-transfers)
21. [Round-ups and the Coin Jar](#21-round-ups-and-the-coin-jar)
22. [The joint account and the household](#22-the-joint-account-and-the-household)
23. [Projection and the running balance](#23-projection-and-the-running-balance)
24. [Module: Home](#24-module-home)
25. [Module: Wallet](#25-module-wallet)
26. [Module: Borrowing](#26-module-borrowing)
27. [Module: Bills](#27-module-bills)
28. [Module: Transactions](#28-module-transactions)
29. [Module: What-if](#29-module-what-if)
30. [Charts and hit-testing](#30-charts-and-hit-testing)
31. [Progress bars, rings and RAG](#31-progress-bars-rings-and-rag)
32. [Categories and icons](#32-categories-and-icons)
33. [Delete semantics](#33-delete-semantics)
34. [Testing: the verify suite](#34-testing-the-verify-suite)
35. [Known limitations and open items](#35-known-limitations-and-open-items)

**The sync layer — this app only**

36. [Why the sync layer is shaped like this](#36-why-the-sync-layer-is-shaped-like-this)
37. [The table registry and the Sync Streams](#37-the-table-registry-and-the-sync-streams)
38. [The mapping boundary](#38-the-mapping-boundary)
39. [Narrow writes and the connector](#39-narrow-writes-and-the-connector)
40. [`powerSyncLedgerStore`](#40-powersyncledgerstore)
41. [Boot, auth and the rescue](#41-boot-auth-and-the-rescue)
42. [Households, link codes and "Set as me"](#42-households-link-codes-and-set-as-me)
43. [Imports, ids, patches and Backup & Restore](#43-imports-ids-patches-and-backup--restore)
44. [The divergence register, and the other apps on this project](#44-the-divergence-register-and-the-other-apps-on-this-project)
45. [Low-balance alerts](#45-low-balance-alerts-prompt-14-part-7)

---

## 1. Architecture overview

Vite + React 19 + TypeScript, Tailwind v4, React Router (`HashRouter`, for GitHub Pages), `date-fns`
for date arithmetic, `lucide-react` for icons, `nanoid` for ids — plus `@supabase/supabase-js`,
`@powersync/web` and `@journeyapps/wa-sqlite` for the sync layer (§36 onward).

```
┌────────────────────────────────────────────────────────────┐
│  pages/            Home · Salary · Loans · Bills ·         │
│                    Expenses · Scenarios                    │
│      ▲ reads derived values, calls mutations               │
│      │                                                     │
│  context/LedgerContext.tsx                                 │
│      one AppDataV2 blob · ~76 mutations · no persistence    │
│      ▲                              │ store.save(next,prev)│
│      │ store.load()                 ▼                      │
│  lib/store/LedgerStore.ts ── powerSyncLedgerStore          │
│                                  └─ PowerSync (local SQLite│
│                                     over OPFS) ⇄ Supabase  │
│                                                            │
│  lib/*.ts   PURE finance engines — no React, no storage.   │
│             Every verify script points here.               │
└────────────────────────────────────────────────────────────┘
```

**The layering rule.** `src/lib` is pure: no React, no `localStorage`, no `Date.now()` hidden
inside a calculation (an "as of" date is always a parameter). That is what lets
`scripts/verify-*.ts` run the real functions in Node against the real backup files. A calculation
that only exists inside a component cannot be verified, which is why things like
`progressSection.ts` and `cycleSummary.ts` were pulled out of `Home.tsx`.

**The single-blob rule.** All state is one `AppDataV2` object. `LedgerContext` owns every
mutation; pages never write to storage and never mutate `data` directly. This is what makes the
store interface possible — and what makes a single-key backup meaningful.

---

## 2. File structure

```
src/
  App.tsx                 Shell, routes, scroll reset, LedgerProvider + AppGuards
  main.tsx                createRoot — identical in every app
  index.css               Design tokens, base styles, edge fades
  types/
    ledger.ts             AppDataV2 and every entity. THE COMMENTS ARE THE SPEC
    models.ts             Legacy shapes still in use: BillLocation, Scenario, tax inputs
  context/
    LedgerContext.tsx     ~76 mutations over one blob. Byte-identical in both live apps
    LedgerProvider.test.tsx
  lib/
    store/
      LedgerStore.ts            The interface
      localStorageLedgerStore.ts The offline implementation (still present, still the default
                                 export the provider falls back to)
      powerSyncLedgerStore.ts   SYNC APP ONLY — the wired-in store (§40)
    powersync/                  SYNC APP ONLY (§36–§43)
      tables.ts schema.ts mapping.ts writes.ts connector.ts database.ts
      household.ts linking.ts importIds.ts legacyData.ts backup.ts
      powerSyncAdapter.ts
    supabaseClient.ts           SYNC APP ONLY — one client, scoped to this app's schema
    ledgerStorage.ts      load/save/migrate against one localStorage key
    schedule.ts           RecurringTemplate → occurrences
    occurrenceOverrides.ts Shared override rules for every schedule that has them
    scheduleChange.ts     "Change from this payment" for the non-template generators
    autoClear.ts          Materialise what is due; reverse what is no longer due
    pendingSweep.ts       What happens to generated rows when the generator is deleted
    projection.ts         Cleared + generated future, to a horizon
    runningBalance.ts     signedAmount / isLedgerTransaction — the sign convention
    cycleSummary.ts       The Personal/Joint income-vs-outgoings breakdown card
    averageSpendForecast.ts Placeholder ad-hoc spend, as a daily rate
    payCycle.ts           Paydays, bank holidays, cycle bounds
    fiscalCalendar.ts     4-4-4 fiscal years and the 5-week P13
    tax.ts                UK PAYE, per period
    salaryLedger.ts       Salary occurrences and net pay for a period
    salarySortLedger.ts   Salary Sort suggestions and conflicts
    pensionLedger.ts      Pensions as scheduled income; resolveCycleBounds
    loans.ts / ledgerLoans.ts  Amortisation, overpayments, settlement, progress
    interestConventions.ts Loan interest convention library + best-fit
    loanLedger.ts         A loan's own card, ledger and trend series
    creditCards.ts        The card engine
    potLedger.ts / savingsPotLedger.ts  Pot and savings-pot ledgers
    savingsInterest.ts    AER and daily-accrual interest
    transferLedger.ts     Transfer endpoints and per-entity signs
    roundUp.ts            The round-up predicate
    jointLedger.ts / jointAccountLedger.ts / householdLedger.ts
    household.ts          reconcilePersonReferences — load-time self-healing
    deleteReassign.ts     RESTRICT deletes and staged reassignment
    locationChange.ts     Moving where a bill/loan/card is paid from
    progressSection.ts    The pure half of the progress section (bar + ring numbers)
    purchaseImpact.ts     The date-aware What-if action
    scenarios.ts          The date-free What-if engine
    legacyBridge.ts       AppDataV2 → legacy AppData adapter for scenarios.ts
    categories.ts / billIcons.ts / extendedIcons.ts / iconSuggestions.ts / datamuse.ts
    categorySuggestion.ts Category pre-pick from a similar past transaction name
    format.ts / date.ts / finance.ts / bills.ts / pickerFirst.ts
  pages/
    Home.tsx        4.4k lines — the deck, the ledger, the progress section, trends
    Salary.tsx      5.4k lines — the Wallet
    Expenses.tsx    4.0k lines — four tabs
    Loans.tsx       2.5k lines — loans and credit cards
    Scenarios.tsx   1.4k lines — What-if
    Bills.tsx       1.0k lines — bills
  components/       ~33 shared components (see §7–§8), plus SYNC APP ONLY:
                    SyncRoot.tsx AuthGate.tsx AccountModal.tsx
                    LegacyDataMigration.tsx DuplicatePersonBanner.tsx syncControls.ts
  context/AuthContext.tsx   SYNC APP ONLY — Supabase Auth session state
scripts/
  verify-*.ts       executable checks, including the sync-only ones (§44)
  check-divergence.ts  the guard against drifting from personal-ledger
  check-sync-build.ts  proves the LIVE bundle carries this app's sync wiring
  print-sync-streams.ts prints the Sync Streams YAML from tables.ts
  lib/fakeSyncDb.ts    in-memory stand-in for PowerSync's local database
  fixtures/         real backups and baselines
```

---

## 3. The data model

`AppDataV2` (`src/types/ledger.ts`) is fourteen lists plus two scalars:

```ts
interface AppDataV2 {
  people: Person[]
  categories: Category[]
  recurringTemplates: RecurringTemplate[]
  loans: Loan[]
  creditCards: CreditCard[]
  pensions: Pension[]
  savingsPots: SavingsPot[]
  pots: Pot[]
  transactions: Transaction[]
  payCycles: PayCycleConfig[]      // one per person
  salarySorts: SalarySort[]
  scenarios: WhatIfScenario[]
  primaryPersonId: string
  jointAccount: JointAccountConfig | null
}
```

> 🚨 **`src/types/ledger.ts` is heavily commented and the comments are the specification.** Read
> the comment on a field before changing what it means. Several of them record a decision that is
> not recoverable from the code.

### `Transaction` — the only thing that carries money

| Field | Meaning |
|---|---|
| `date` | When it clears or is due — not when it was entered |
| `amount` | Always positive; `direction` decides the sign |
| `direction` | `'in'` / `'out'`. On the Personal/Joint/Household ledger this unambiguously controls display sign |
| `status` | `'cleared'` / `'pending'` |
| `type` | What it represents — see below |
| `location` | `'personal'` / `'joint'` / `'pot'` / `'savings'` |
| `ownerId` | Whose personal account, when `location === 'personal'` |
| `sourceType` / `sourceId` | Back-link to the generator |
| `occurrenceOriginalDate` | Which *slot* of that generator this row is — see §11 |
| `creditCardId` / `savingsPotId` / `potId` | Which entity's own ledger this belongs to |
| `fromLocation` / `toLocation` | A transfer's two endpoints — the authoritative sides |
| `roundedFrom` / `roundingPotId` / `roundUpSkipped` | Round-ups — see §21 |
| `payee` / `payeeSharePercent` | The joint two-way split |
| `followsPayday` / `followsCycleStart` | Display badges; the date is already resolved |

**`TransactionType`,** and what each one does to the personal cash balance:

| Type | Personal ledger | Notes |
|---|---|---|
| `bill_payment`, `loan_payment` | −, when `location: 'personal'` | Generated from a template or loan |
| `expense` | − | Ad-hoc cash out |
| `income`, `bonus` | + | Ad-hoc in; a bonus is taxed properly but logs standalone |
| `salary` | + | Generated from `Person.salaryHistory` |
| `pension_income` | + | Its own type so the row can carry the pension's name |
| `credit_card_spend` | **no effect** | Only on that card's own list, shown positive there |
| `credit_card_payment` | − | Paying down a card is cash out of your account |
| `savings_interest` | **no effect** | The bank's money moving inside a pot |
| `transfer` | ± | The generic replacement for the six deposit/withdrawal types |
| `savings_deposit`/`_withdrawal`, `joint_deposit`/`_withdrawal`, `pot_deposit`/`_withdrawal` | ± | **Superseded** by `transfer`. Kept in the union so persisted backups still load |

> **The sign is type-derived on an entity's own list, direction-derived on the personal ledger.**
> A credit-card payment is negative on Personal and negative-on-the-card (it reduced what is
> owed); a card spend is invisible on Personal and positive on the card. `runningBalance.ts`'s
> `signedAmount` is the one place `direction` becomes a number for the personal ledger; each
> entity ledger (`potSignedAmount`, `jointAccountSignedAmount`, `loanSignedAmount`) has its own.

### The generator entities

- **`RecurringTemplate`** — bills, recurring transactions and recurring transfers, discriminated by
  `kind`. 🚨 **`kind` is `undefined` for a real bill** — it is never set to the literal `'bill'`.
  Filters must test `kind !== 'transfer'`, never `kind === 'bill'`. Getting this backwards broke
  the pot checklist entirely once already.
- **`Loan`** — monthly payment (with history), term, start date, principal, optional APR, advance
  date, a fitted `interestConventionId` + `calibratedMonthlyRate`, `settlementMultiplier`,
  `statementCalibrationLines`, one-off `overpayments[]` and one `recurringOverpayment`.
- **`CreditCard`** — APR, a `currentBalance` **anchor** at `balanceAsOfDate`, a minimum payment
  (fixed or percent), a payment day, an optional statement window, `lumpPayments[]` and
  `minimumPaymentOverrides[]`.
- **`Pension`** — name, amount history, frequency, anchor, weekend adjustment, overrides.
- **`SavingsPot`** — opening balance/date, interest method with its own history and overrides, an
  interest destination, recurring deposits, an optional target.
- **`Pot`** — opening balance/date, recurring deposits, `isCoinJar`.
- **`Person`** + **`SalarySnapshot`** (`recordedSeq`-ordered) + **`SalaryOverride`**.
- **`PayCycleConfig`** — one per person: payday, weekend adjustment, cycle start, `paydayHistory`,
  `paySchedule`, `roundUpEnabled` + `roundUpHistory`, `salarySortBasis`.

---

## 4. Persistence and the `LedgerStore` interface

```ts
interface LedgerStore {
  load(): AppDataV2 | null | Promise<AppDataV2 | null>
  save(next: AppDataV2, prev: AppDataV2): void
  subscribe?(cb: (data: AppDataV2, wholesale: boolean) => void): () => void
}
```

- `load()` returns **migrated** data. `migrateLedgerData` runs inside the store, so the provider
  stays ignorant of schema.
- A synchronous `load` renders on the very first render, so the offline app gets no loading flash.
  Only a Promise puts the provider into a loading state — which is what the sync app needs.
- `save` is called on **every** change, undebounced, and must never throw.
- `subscribe` is optional; `wholesale` bumps `importGeneration` (§5).

**This app wires in `powerSyncLedgerStore`** from `App.tsx` — that one wiring file is the only
divergence above the store. **`LedgerContext.tsx` does not know the sync layer exists.**

**The offline implementation** is `localStorageLedgerStore`: a thin wrapper over
`lib/ledgerStorage.ts`'s existing `loadLedgerData` / `saveLedgerData`, on one key,
`localStorage['ledger:app-data-v2:v1']`. Same key, same migration, same JSON format, same error
handling (log, never throw). `createLocalStorageLedgerStore({ storage, key })` exists for tests.

> 🚨 `ledger:app-data-v2:v1` on this origin is also the **offline `personal-ledger` app's** key —
> a real, unbacked-up ledger on that person's devices. In this app it is **read** by the rescue
> (§41) and by nothing else, ever. `verify-ledger-store.ts` snapshots the context's 76-member
> public API so a mutation cannot be added or removed silently, and is widened here for the one
> sync-only file allowed to read that key.

**Why the interface exists at all:** so this app can pass `powerSyncLedgerStore` from its
`App.tsx` while `LedgerContext.tsx` stays byte-identical in both repos. **If that file ever needs
to differ between the apps, the interface is leaking — reconsider it rather than forking the
file.**

---

## 5. `LedgerContext` — the mutation surface

One provider, one `AppDataV2` in `useState`, ~76 exported members. Everything goes through
`setDataState`, which writes to the store in the same pass. Pages call mutations; they never touch
storage.

The shape of the API, by area: categories (3), transactions (4), credit cards (7), loans (8),
recurring templates (5), people and pay cycles (8), salary (8), savings pots (6), pots (6),
pensions (3), transfers and Salary Sorts (6), scenarios (3), joint account (3), location
assignment (4), deletes with resolutions (1).

### `importGeneration`

`setData` (a wholesale replacement — a restore, or an import) bumps `importGeneration`. `Salary.tsx`,
`Bills.tsx` and `Loans.tsx` each have a `useEffect` keyed on it to resync derived UI state:
section-open flags, default owner ids, expanded rows.

> **Ordinary mutations must not bump it**, or sections snap open and shut under the user
> mid-edit.

> 🚨 **Under PowerSync, `setData` stops being the only wholesale-replacement path.** A first sync,
> or a large inbound sync, delivers a whole new dataset without ever calling `setData`. The store
> therefore marks its **first delivery `wholesale`**, which bumps `importGeneration` through the
> provider's `subscribe` callback. Without that, every one of those pages renders stale derived
> state after signing in.

### The first save

`LedgerProvider`'s first save is `save(data, data)` — the long-standing write-back of freshly
migrated data on startup. **That is one of the three reasons the first-sync gate (§40) exists**:
ungated, a device that had not yet synced would push freshly seeded defaults into a household that
already has data.

---

## 6. App shell, viewport and navigation

`App.tsx` renders `LedgerProvider` → `AppGuards` → `HashRouter` → `#app-shell`.

- **`--app-height`** is measured in JS in `index.html` rather than using `100dvh`/`100vh`. iOS
  standalone reports a stale viewport on first paint, and there is no scroll to force a recompute.
- **`#app-shell` is the single `position: relative` anchor**, and `BottomNav` is `absolute`
  against it. `fixed` breaks on iOS standalone for the same reason.
- **`#app-content` is the app's only scroll container.** Route changes therefore reset its scroll
  manually (`ScrollToTop`), and every overlay must portal out of it (§8).
- **`AppGuards`** holds app-wide blocking checks. Currently one: the first time any path creates a
  joint-location bill or loan, `needsJointAccountSetup(data)` fires `JointAccountSetupModal` so
  the joint account gets a real opening balance. Checked once, here, rather than inside both
  pages' save handlers.

---

## 7. Design system

Tokens live in `src/index.css`. Dark ground (`--color-bg: #0e1320`), layered surfaces
(`--color-bg-elevated`, `--color-surface`, `--color-surface-raised`), three ink weights, one track
colour, semantic positive/negative/warning, and **one accent: `--color-coral: #ff5b4c`**.

Fonts: **Space Grotesk** (display), **Inter** (body), **JetBrains Mono** (figures), from Google
Fonts.

### Shared components

| Component | Role |
|---|---|
| `BottomNav` | The floating nav pill |
| `WalletStack` | The Home deck — stacked cards, tap to bring to front, MRU ordering |
| `BankCard` | A hero card face |
| `CollapsibleSection` | The Wallet's section wrapper; its `+` can force it open |
| `SwipeToDelete` | The universal delete gesture. Respects `[data-no-swipe]` |
| `ProgressRing` / `ProgressBar` / `RagLegend` | §31 |
| `TrendChart` | `BalanceSpendChart` and `SavingsPotPillChart` — §30 |
| `CategoryIcon` / `CategoryIconPickerModal` / `CategoryManagerModal` | §32 |
| `NumberInput` | Numeric-keypad input with the app's parsing rules |
| `EditField` / `FormButtons` / `SavedFlash` | Form primitives; `SavedFlash` is the green "Saved" pulse |
| `ConfirmModal` / `DeleteGuardModal` / `RecurringChangeConfirmModal` | Confirmations |
| `EffectiveDatedChangeFlow` | **The shared "which payment does this start from?" picker**, in either of its two date modes — §13 |
| `PausedOccurrencesControl` | The shared pause/resume list for every schedule |
| `SplitEditor` | The two-way joint split |
| `TransferSteps` | The shared From/To wizard |
| `LocationEditor` | Current account / Joint / a Pot |
| `DeductionModal` | A salary deduction |
| `RebalanceAccountsModal` / `JointAccountSetupModal` / `AttachBonusButton` | One-purpose modals |
| `HeaderAccessory` | **A deliberately empty slot.** Renders nothing unless an app fills it — which is how *this* app puts its Account button in the Wallet header while `Salary.tsx` stays identical in both repos. It is shared with `personal-ledger` and is deliberately **not** a divergence carve-out |

### Small shared UI is duplicated on purpose

`PersonPickerCard` and `LocationPickerCard` exist as near-identical local copies in `Bills.tsx`
and `Loans.tsx`. That is the codebase's convention for small page-local UI. What *is* shared is the
**decision**, not the component: `lib/pickerFirst.ts` owns whether the picker step can be skipped,
so three files cannot drift into three different booleans.

---

## 8. Modals, sheets and portals

**Every modal portals to `document.body`** via `createPortal`. Page components render inside
`#app-content`, which is `overflow-y-auto`; an overlay inside it is clipped, and the bottom nav
renders on top of it. Neither a z-index bump nor switching to `absolute` fixes it — the second
makes it worse. `FiltersSheet` is the reference implementation; `TrendsModal` copies its portal
pattern verbatim for exactly this reason.

**`RowSheet`** (`components/RowSheet.tsx`) is a card's edit surface as a bottom sheet, with a title
and an X; `OpensSheetIcon` (a panel rising from the bottom, not a chevron) marks a card that opens
one. A sheet opened from inside another sheet is portalled later, so it stacks on top.

> 🚨 **`RowSheet` sits at `z-[450]`, BELOW the modal layer (`z-[500]` and up) and above the nav
> (`z-[100]`).** The forms inside a sheet open their own modals — a deduction, "from which
> payment?", the category picker — and a sheet at or above their level hides them behind itself.
> `verify-salary-sheets.ts` pins the band.

---

## 9. The generator contract

Every generator in `src/lib` obeys the same contract:

> **Compute what SHOULD exist in this range. Do not look at what does. The caller dedupes.**

Pure, idempotent, no writes. The dedupe key is `sourceType:sourceId:date`, and
`autoClearDuePayments` builds **one global** key set shared by every step —
deliberately location-agnostic. Per-location sets produced duplicate transactions when a bill's
location changed twice with a past effective date.

Generators, and where they live:

| Generator | File | Emits |
|---|---|---|
| Recurring templates (bills, transactions, transfers) | `schedule.ts` | `bill_payment`, `expense`/`income`, `transfer` |
| Loans | `ledgerLoans.ts` | `loan_payment` (+ overpayment, settlement) |
| Credit-card minimums | `creditCards.ts` | `credit_card_payment` |
| Salary | `salaryLedger.ts` | `salary` |
| Pensions | `pensionLedger.ts` | `pension_income` |
| Pot / savings-pot recurring deposits | `potLedger.ts` / `savingsPotLedger.ts` | `transfer` |
| Savings interest | `savingsPotLedger.ts` + `savingsInterest.ts` | `savings_interest` |

Each of `pensionLedger`, `savingsPotLedger` and `potLedger` is a **deliberate near-copy** of
`schedule.ts`'s date walker rather than a shared generic one. `schedule.ts`'s functions read
`RecurringTemplate`-only fields throughout, and genericising it would touch the Bills/Transactions
pipeline it is already load-bearing for. The *algorithm* is intentionally identical; only the field
set differs.

---

## 10. Auto-clear

`lib/autoClear.ts`. **There is no tap-to-clear anywhere in the app.**

Two separate things come due, and both are handled:

1. Anything **generated** whose date has arrived is materialised into a real, persisted, `cleared`
   `Transaction` for the first time.
2. Anything **already stored but still pending** whose date has arrived — a future-dated logged
   lump payment, an ad-hoc expense — is flipped to `cleared`. Without this step, nothing else in
   the app ever revisits a persisted pending row.

Pure and idempotent: it returns the **same `data` reference, unchanged**, when there is nothing to
settle, which is what lets the caller run it on every load without causing a write.

**Clearing runs both ways.** No row is ever `cleared` while it is dated after today:
`reconcileRecurringTemplateTransactions` reopens a generated row, and `reopenFutureClearedRows`
(the step after the reconcilers) reopens **any** stored row, ad-hoc entries and one-off transfers
included. Both are *state* rules rather than transitions, so a row already stranded self-heals on
load and clears again on its own date. Safe only because `autoClearDuePayments` is the only thing
in the app that clears anything, and clearing has no side effect of its own. **If a manual "mark as
cleared" path is ever added, this needs revisiting.**

🚨 **An edit that changes the date must re-derive the status.** Status comes from the date when a
row is created; `updateTransaction` merges the edit in, so without `reopenIfRedatedToFuture` a row
added as today and moved to next week stays `cleared`. The Current balance (every cleared row,
unbounded by date) then counts it while the running balance (a date-ordered fold) does not reach it
until its date, and the two figures disagree by its amount. `verify-future-cleared-row.ts`, on a
real backup where the gap was £250.

**The edit window** (`lib/editWindow.ts`, `EDIT_WINDOW_DAYS = 5`). A payment dated in the last five
days, today included, can still be corrected: a payment on 9 Oct is open 9–13 Oct and settles on
14 Oct. One rule, read by every surface that decides it, so they cannot disagree:

| Surface | Inside the window | Outside it |
|---|---|---|
| The fold (`isSettled`, §28) | stays beside the pending items | folds into its month / Cleared |
| *Manage upcoming payments* (§11) | every payment is listed | only the last past payment, if none is inside |
| Pausing a cleared payment | its row is **removed** (round-up included) | the row is kept; only the schedule changes |
| Deleting the generator (§33) | its cleared rows are swept | its cleared rows are kept |

Pausing is enforced by `dropPausedRowsInEditWindow`, the first reconciler `autoClearDuePayments`
runs: any generated row inside the window whose slot is paused is dropped, written as **state**, so
whichever device paused it, the generator (which skips paused slots) does not bring it back, and
unpausing re-materialises it under the same deterministic id. It covers all five pause mechanisms —
recurring templates, pensions, pot deposits, savings-pot deposits and loan recurring overpayments.
🚨 **A loan's pauses are keyed on the LOAN PERIOD date, not the payment's real date**; the two
differ whenever the overpayment's day of the month differs from the loan's, so the row's date is
mapped back to its period (`scheduledLoanRecurringOverpaymentRealDates`) before the check.

🚨 **Always ask `isInEditWindow`; never compare against "today" directly.** A pause or delete that
removes a cleared row with no lower bound rewrites history: Coin Jar balances and loan progress
move with no visible cause. `verify-edit-window.ts` exercises all five pause paths end to end
against a 6-days-old control.

**Deterministic ids.** Every materialised payment gets `id = 'auto:' + dedupeKey(...)`
(`autoClearedTransactionId`). Offline, nothing changes but the id. It exists for the sync app,
where two devices clearing the same payment before syncing used to create two rows and double the
household balance. **Rule: any row the app creates without a user action must get a deterministic
id.** Pinned by `verify-auto-clear-ids.ts`.

**Look-ahead for payments moved earlier.** Every override-bearing walk steps through *original*
slot dates and applies a moved date afterwards, so a walk that stops at `rangeEnd` never sees a
slot after the range that was moved *into* it. The walks now run
`earlyMoveLookaheadDays(overrides)` past the end (**0** when no override moves a slot earlier, so
nothing else changes), plus ten days for a pension with the working-day adjustment. Two rules stop
double counting: a slot reached only by the look-ahead counts only if its moved date is inside the
range, and a payment moved to before a range's start belongs to the earlier range.

**Pending sweep on delete** (`lib/pendingSweep.ts`): deleting a generator removes its **pending**
rows. Cleared rows survive — deleting the generator does not un-happen the payment — with one
exception, `isSweepableOnGeneratorDelete`: a cleared row inside the edit window (above) is swept
too. Loans need their own matcher, because a one-off overpayment's `sourceId` is the
*overpayment's* id, not the loan's (§17). Deleting only a loan's recurring overpayment
(`removeLoanRecurringOverpaymentFromData`) uses the same exported predicate — never restate it
inline, or the copy keeps an old rule when this one changes.

---

## 11. Occurrence identity and overrides

> 🚨 **A materialised occurrence's identity is its SLOT, not its date.**

`Transaction.occurrenceOriginalDate` holds the occurrence's natural, anchor-walked date — the same
key `RecurringTemplate.occurrenceOverrides` uses. **Identify a generated row by that, never by
`t.date`**, because a per-occurrence date move changes the date.

The bug this fixed: the reconciler matched its row by either end of a *single* move, so a **second**
move stranded the row (the intermediate date is recorded nowhere) and the generator materialised
the same occurrence again — two cleared rows, both counting against the balance. All three
single-occurrence surfaces share one generator and one reconciler, so all three had it.

> **`dedupeKey` is deliberately still `sourceType:sourceId:date`.** Do not "finish the job" by
> keying it off `occurrenceOriginalDate`: rows materialised before that field existed carry none,
> so their key would stop matching fresh candidates and every legacy row would duplicate. The
> reconciler moving the row onto the override's current date is what makes the date-based key
> correct again. Legacy rows are stamped on first sight; there is no migration.

**`RecurringOccurrenceOverride`** is `{ originalDate, date?, amount?, deleted? }` and is shared by
templates, pensions, pots and savings pots. `lib/occurrenceOverrides.ts` owns the shared rules.

**The "· Adjusted" badge** comes from one rule, `isOccurrenceAdjusted(actual, natural)`: the date
**or** the amount differs, to the penny. Each schedule wraps it because "natural" differs — a
follows-payday transfer's natural date is payday-resolved; a pension's weekend shift is natural;
pots compare against the standing amount. **"An override exists" is the wrong test**: an override
set back to the standing amount is not adjusted, and a paused occurrence shows "Paused", never
"Adjusted".

**"Manage upcoming payments" is one window for all seven lists**: `manageUpcomingRange(asOf)`
(−13 months to +13 years, wide enough for an annual schedule) then
`trimToManageUpcoming(rows, dateOf, asOf)` → every payment inside the edit window (§10) — or, when
none is, the last payment on or before today — plus the next twelve. A weekly payment can have two
inside the window, and both are listed because both can still be paused or corrected. Compared by
the **displayed** date, so a payment moved earlier counts by its moved date, and a payment due today
is a past payment, not an upcoming one. The open card is `[data-no-swipe]`.

**Its trigger is ONE control, rendered unconditionally.** A full-width pill with a `1px solid
var(--color-track)` border, white text, and `py-1.5 text-xs` — one step shorter than
`CancelButton`'s `py-2 text-sm`, so a form's Cancel/Save pair still reads as the primary pair on the
card. Text and chevron are centred together; the chevron points down to expand and up to collapse.
Its fill is an **8% white overlay**, not a palette colour, because the control appears both on an
ordinary `--color-surface` card and on the `--color-bg-elevated` open card: an overlay lands
slightly lighter than whichever is behind it, so one value is right everywhere and a new call site
needs no decision. A fixed `--color-surface` fill is invisible on a surface card — only its border
shows.

🚨 **The trigger renders OUTSIDE the open card, in the same DOM position either way.** Rendering it
inside that card — or as two elements, one per branch of a ternary — puts the card's own `p-3` above
it, so the button drops 12px the moment the section opens and rises again on close.
`verify-manage-upcoming-trigger.ts` asserts one element, rendered unconditionally, outside the card,
and compares its height to `CancelButton`'s own classes rather than a hardcoded value, so restyling
Cancel cannot silently make this the taller of the two.

**Date-moving transfers are range-checked by the date they are PAID.** A `followsPayday` /
`followsCycleStart` transfer's slot resolves to a later date, up to a full pay period later. A range
starting between the slot and the payday used to drop that payment silently. Those walks now start
two months early and filter by the **resolved** date; identity is still the slot. Plain templates
are unaffected (slot === date). **If you add a "from today" view of transfers you get this for
free — do not filter by `originalDate`.**

---

## 12. Effective-dated history

Several entities record a change as a dated entry rather than overwriting a value:
`RecurringTemplate.amountHistory`, `Loan.monthlyPaymentHistory`,
`LoanRecurringOverpayment.amountHistory`, `Pension.amountHistory`, `SavingsPot.interestHistory`,
`Person.salaryHistory`, `PayCycleConfig.paydayHistory` and `roundUpHistory`, plus
`locationHistory` on templates, loans and cards.

> 🚨 **Array order is load-bearing.** Five resolvers break same-`effectiveFrom` ties by **array
> index** — recency of recording: `resolveTemplateAmount`, `resolveRecurringOverpaymentAmount`,
> `resolveMonthlyPayment`, `resolvePensionAmount`, and the savings-interest resolver. **Never sort
> these arrays.** `verify-bill-amount-tiebreak.ts` documents the real bug this prevents.

**The one exception: `Person.salaryHistory`** tie-breaks on `SalarySnapshot.recordedSeq`, an
explicit per-person ordinal, because it is the one of the six that becomes a real *table* in the
sync app's schema, where row order does not exist. `findApplicableSnapshot` and
`latestSalarySnapshot` use the same rule; the array index survives only as a defensive fallback.

The design decision is explicitly **"fix the resolver, don't migrate the data"** — corrupted
history self-heals by being resolved correctly. Do not add a data migration on the assumption
duplicates are damage.

**A dated on/off switch needs a start date.** `roundUpHistory` mirrors `paydayHistory`'s shape and
adds `from`. A payday rule can safely govern all of time before the first recorded change, because
*some* payday rule has always applied. Rounding has not — before it was first switched on it was
off. Without an explicit start, switching rounding off retroactively declares it to have been on
for every date before it existed, and every historic card expense starts reporting as rounded.
**Anything else recording a dated on/off switch needs the same field.**

---

## 13. Schedule changes

> 🚨 **Changing WHEN a schedule pays re-dates stored payments; it never re-creates them.**

Every generator re-derives occurrences on the fly and dedupes against stored rows by **date**
(templates by slot). Changing the day, frequency or follows-payday rule of any schedule therefore
orphaned every stored payment and re-materialised the whole history on the new day. That was
confirmed on templates, loans, recurring overpayments, card payment days, salary paydays, pensions
and savings-interest opening dates.

**The rule, on every surface:** the user picks the payment the change starts from
(`EffectiveDatedChangeFlow`).

- Stored payments from that one on are re-dated one-to-one (k-th old → k-th new).
- Keyed data moves with them: overrides, pauses, amount boundaries, salary overrides and sorts,
  card minimum overrides.
- Nothing before it is re-generated.

**Two date modes, and which one a caller gets is a statement about the change** (2026-09-22). The
flow's date step is either an **occurrence list** — one button per real upcoming payment — or a
**plain `<input type="date">` calendar (`datePicker`)**:

| Mode | For | Why |
|---|---|---|
| `occurrences` | Anything that **re-dates something stored**: a payday, a bill's amount, a loan payment, a pension | The new rule has to take hold on a date a payment actually falls on |
| `datePicker` | A change that **re-dates nothing** — so far, only the round-up on/off switch (§21) | Any calendar date is legitimate, including one that is not a payday |

> 🚨 **Do not fold the two into one.** A payday change borrowing the calendar could be dated to a
> day no salary is ever paid on; a round-up switch borrowing the occurrence list gets the two bugs
> §21 records. The calendar step carries its own Continue, disabled while the field is empty,
> because a date input — unlike a list of buttons — advances nothing by itself.

**How each generator enforces "nothing before":**

| Generator | Mechanism |
|---|---|
| Templates | Re-anchor (`applyTemplateScheduleChange`), plus `anchorDayOfMonth` for a 31st anchored on a short month |
| Pensions, loans, overpayments, cards | `scheduleFrom` floors (`lib/scheduleChange.ts`) |
| Salary | `PayCycleConfig.paydayHistory` |
| Savings interest | A period already paid on another day is skipped |

**Any new generator, or any new editable date on an existing one, needs this too.**
`verify-no-duplicates-on-schedule-edit.ts` is the template for proving it: old behaviour
duplicates, new does not, earlier rows untouched, auto-clear stable, projected ledger clean.

Two details that cost real time:

- **A payday change has two boundaries** — `until` (the chosen payday's old date) and
  `nextRuleFrom` (its new date). They differ, and 2nd → 28th makes September hold two paydays.
- **The picker shows display dates; identity is the slot.** Always map through
  `occurrenceSlotForDate` (with the pay cycle, for follows-payday transfers).
- **Moving the FIRST payment moves the start, exactly to the date typed.** A template's new anchor
  is otherwise the slot of the new pattern nearest the chosen payment, after the last payment
  before it — which keeps every earlier payment where it was. Before the first payment there are
  none, and snapping turned a date edit into a phase edit: a schedule every 2 weeks from 21 Oct
  could not be moved to 7 Oct (the nearest slot to 21 Oct is 21 Oct), so a new pot's transfers
  looked frozen until then, and a not-yet-started monthly moved 21 Oct → 7 Nov went to 7 Oct.
  `applyTemplateScheduleChange` uses the edited date as the anchor when the chosen payment is the
  first slot. `verify-schedule-change-first-payment.ts`, with a started bill as the control.

**The reconciler must resolve dates exactly as the generator does.**
`reconcileRecurringTemplateTransactions` once used `override?.date ?? slot`, while the generator
applies `resolveTemplateOccurrenceDate` (payday / cycle-start) on top — so every follows-payday
transfer's stored row was moved back to its slot on the next load and the payday row was generated
again: **one more duplicate per load, live, needing no user action.** It also skips rows whose slot
is before the template's anchor; those belong to an earlier schedule, and re-pricing them rewrites
paid history.

**Location changes are different.** `lib/locationChange.ts` is deliberately *not* forward-only the
way an amount change is: moving where a bill or loan is paid from is a **one-time rewrite** of
every existing transaction for it dated on or after the chosen date, cleared ones included, because
the question being answered is "which payments left my personal ledger". Future occurrences
generate against the entity's own updated `location`/`potId`.

---

## 14. Pay cycles, paydays and the fiscal calendar

`lib/payCycle.ts` holds **two deliberately independent dates**:

- **Payday** — the nominal day-of-month salary arrives, adjusted to the last working day on or
  before it if that day is a weekend or a UK bank holiday.
- **Cycle boundary** — the budgeting "month" (e.g. 14th–13th) used for summary and projection
  scoping. It stays fixed even when payday drifts a day or two earlier.

They are separate fields on `PayCycleConfig` for exactly this reason. **Do not derive one from the
other.** (`cycleStartFollowsPayday` is the opt-in that ties them, per person.)

Bank holidays are **computed, not tabulated**, so payday resolution keeps working for any future
year without a data update: the real UK substitute-day rule for fixed-date holidays falling on a
weekend, and Easter computed for Good Friday and Easter Monday. England & Wales only — Scotland and
NI diverge, and there is no location setting.

### Pay frequency vs pay schedule

> 🚨 **Pay FREQUENCY is tax; pay SCHEDULE is dates.**

- `SalarySnapshot.payFrequency` chooses the **tax** thresholds:
  `'monthly' | 'four_weekly' | 'four_weekly_fiscal'`.
- `PayCycleConfig.paySchedule` is the **date** schedule. Absent means monthly, so every config
  saved before this feature is unchanged.
- **The two must agree.** `salaryNeedsPayDate(person, payCycle)` says when they do not. Salary is
  then **not generated** and the Wallet asks for the date. Nothing is guessed or written silently.
- **One source of pay dates.** `paydaysForMonth` (a four-weekly rule contributes the paydays that
  *land* in the month) feeds every pay-date list and generator, and `cycleBoundsForDate` gives a
  four-weekly earner payday-to-payday cycles. Everything reaches cycles through
  `resolveCycleBounds` → `cycleBoundsForDate`. Joint and Household follow the primary person.

### The fiscal calendar

`lib/fiscalCalendar.ts`. A 4-4-4 fiscal year, 13 periods, ending on the **last pay weekday on or
before 31 March**, starting the day after the previous one ended. 13 × 28 = 364, so when two
year-ends are 371 days apart the year is 53 weeks and **P13 is five weeks**. Those years come every
five *or* six years (2027/28, 2032/33, 2038/39…) because of leap days, so the calendar is computed
from the rule, never from a fixed cycle or a stored table, and extends indefinitely. Every fiscal
year ends before 6 April, so each UK tax year holds exactly 13 paydays.

A five-week period sets `SalaryInput.periodWeeks: 5`, scaling the four-weekly thresholds ×5/4
(`periodsPerYear` 13 → 10.4). Gross, allowance, bands, student loan and percentage deductions all
follow; fixed per-period deductions do not. **Anything computing a net pay must pass the pay cycle,
or a P13 is priced as four weeks.** Everything in this file works on unadjusted nominal dates; the
weekend/bank-holiday adjustment is applied on top by `payCycle.ts` and never moves a period
boundary.

---

## 15. The tax engine

`lib/tax.ts`, rates confirmed for 2026/27.

It calculates **per period**, the way real PAYE does — HMRC's published per-period thresholds and
payroll rounding — rather than computing an annual figure and dividing. Those are not equivalent,
and the difference is not rounding noise.

It is **non-cumulative** ("Month 1" / "Week 1"). For level pay it matches a single real payslip to
the penny; real cumulative PAYE reconciles rounding across the year, so `netAnnual`
(= `netPerPeriod × periods`) can differ from a true year-end figure by a pound or two. That is a
deliberate trade-off: a per-period-exact payslip is the more useful thing for a budgeting app to be
right about.

Covers: Personal Allowance and its £1-per-£2 taper, the 20/40/45 bands, employee NI, student loan
plans 1/2/4/5 and postgraduate, and pension relief at source / salary sacrifice / net pay — each
changing what income tax and NI are actually calculated against. Deductions can be fixed or a
percentage, and pre- or post-tax.

**Not modelled:** Scottish bands (an S code is treated as rest-of-UK), multiple employments,
benefits in kind, higher-rate relief reclaimed through Self Assessment.

`computeNetBonusAmount` runs the same engine to net down a gross bonus. A bonus is **not** folded
into the payday transaction: it logs as its own standalone incoming row, because folding it in
would mean either double counting or silently rewriting a logged bonus into an invisible
adjustment to a different transaction.

---

## 16. Salary, pensions and the Salary Sorter

**Salary** (`lib/salaryLedger.ts`) is a dated history. `computeNetPayForPeriod` returns a manual
`SalaryOverride` for that exact date if one exists, otherwise runs the tax engine against whichever
`SalarySnapshot` was effective then. `generateSalaryTransactions` turns that into dated pending
`salary` rows under the usual generator contract.

**Pensions** (`lib/pensionLedger.ts`) are their own scheduled income source, with a distinct
`pension_income` type purely so the ledger row can carry the pension's own name instead of
everything reading "Salary". `resolveCycleBounds` also lives here — a pay cycle can follow a
pension rather than a salary (`PayCycleConfig.followsIncomeSource`).

### Salary Sort

`lib/salarySortLedger.ts` is read-only: suggestions and conflict detection. The upsert, detach and
orphan cleanup live in `LedgerContext`.

- **A sort belongs to one person.** `SalarySort.personId` scopes every lookup. Until this existed a
  sort was keyed on `payDate` alone, so two people paid on the same date shared one record,
  overwrote each other's targets, and saw each other's amounts in the suggestion box.
- **Older records are attributed, not guessed** — `migrateLedgerData` fills `personId` from the
  owner of the transfers the sort created, which is the same answer it would have had.
- **The ids are derived**, so two devices converge: `sort:<personId>:<payDate>`, its target
  `…:<destination>`, its transfer `…:<destination>:tx`. Records made before this keep their nanoid
  ids; nothing reads the shape.
- **Each target is a real transfer**, independently editable. `sourceType: 'salary_sort'` exists
  purely so `updateTransaction`/`removeTransaction` can keep the owning sort in step, or detach it.
- Destinations are the primary person's own pots and the joint account only — it is the primary
  person's cash that is leaving.
- A target whose transaction is gone is **hidden by `reconcilePersonReferences`, never deleted**.

---

## 17. The loan engine

`lib/ledgerLoans.ts` + `lib/interestConventions.ts` + `lib/loanLedger.ts`.

`buildLoanSchedule` runs genuine reducing-balance interest. The rate comes from
`resolveLoanRateAndConvention`: a fitted `InterestConvention` once calibrated, otherwise a
back-solved flat-monthly baseline from payment + principal + term.

**Why a convention library rather than one formula:** two real loans reconciled against real
statement data during scoping turned out to use genuinely different conventions, and neither
formula fits the other loan's figures well. There is no single "the" loan interest formula to
hard-code, so the engine tests a small, growable library of candidates against whatever statement
lines exist and keeps the best fit (`bestFitConvention`). `Loan.apr` is a reference/pre-fill value
only — it suggests a starting payment via PMT at creation and is **never read by the core engine**,
because a displayed APR is routinely rounded and a lender's real internal rate sits a hair either
side of it. `advanceDate` matters: it is routinely 3–8 weeks before the first payment, and at least
one lender charges interest from it.

### Four source types land on a loan, and one breaks the obvious rule

| `sourceType` | `sourceId` is |
|---|---|
| `loan` | the loan's id |
| `loan_recurring_overpayment` | the loan's id |
| `loan_settlement` | the loan's id |
| **`loan_overpayment`** | **the OVERPAYMENT's own id** |

> 🚨 Anything selecting a loan's rows with `t.sourceId === loan.id` silently drops one-off
> overpayments — and drops them only on the loan's own surfaces, since the funding account's ledger
> filters by type and category instead. Match `loan_overpayment` against **that loan's own
> overpayment ids**; matching on `sourceType` alone would let one loan absorb another's.

### A paid date and a recognised date are different

`buildLoanSchedule` folds a one-off overpayment into whichever period shares its **month**. That is
correct and must not be "fixed" — the engine must not compound interest differently because a lump
landed mid-period. But the absorbing schedule entry is routinely **later** than the day the money
left the account: a payment on the 17th on a loan due the 28th is recognised on the 28th.

> 🚨 **Any "as of today" read derived from `schedule.filter(e => e.date <= today)` is therefore
> wrong for up to a month after every overpayment.** This has bitten twice — a trend chart drawing
> the dip on the wrong date, and `summarizeLoan`/`summarizeLoanProgress` reporting a loan exactly
> as it stood before a £7,000 payment, taking the owed figure, the progress bar, the pie chart and
> the whole Borrowing page with them.

Use the helpers rather than writing a third copy of the consumption loop:
`appliedOneOffOverpayments(loan, schedule)` maps each overpayment to **both** dates, and
`unrecognisedOneOffOverpayments(loan, schedule, asOfIso)` returns what is paid-but-not-yet-
recognised. A one-off overpayment is 100% principal, so crediting the cash straight against capital
is exact. **Once the absorbing period passes, the credit falls to zero and the schedule takes over
— check that boundary in anything new. It is the double-count trap.**

### Two totals, and which one a progress figure needs

- **`nominalTotalPayable`** — the contractual total, deliberately frozen against overpayments and
  pinned by `verify-loan-amortisation.ts`. Right for `summarizeLoan.totalPayable` and settlement.
- **`amortisedTotalPayable`** — the real schedule's own total, after every logged overpayment.

A progress figure needs the second. Against the first, **a loan with overpayments can never reach
100%**: overpaying shortens the term and cuts the interest, so the real total falls below the
contractual one and the bar tops out short. `LoanProgress.percentPaid` and `amortisedRemaining` use
the amortised pair; `totalBalance` and `nominalRemaining` keep the contractual view. The two are
identical for a loan with no overpayments, which is why this was invisible for so long.

### Recast, settlement, calibration

- **Recast mode** — every overpayment chooses `reduce_term` (keep the payment, finish sooner) or
  `reduce_payment` (keep the length, pay less).
- **Settlement** — `settlement ≈ balance × (1 + k × monthlyRate)`, `k` defaulting to 2 if more than
  12 months remain and 1 otherwise, overridable once calibrated against a real quote. "Settle this
  loan" logs the **real** amount actually paid, which may differ from the estimate; the loan goes
  `active: false` with a `closedDate` that `summarizeLoan` uses directly as the payoff date rather
  than trusting what the mechanical schedule would predict.
- **Calibration** — `statementCalibrationLines` are kept raw and persisted, so re-fitting always
  uses the whole accumulated set, not just the newest line.

### A loan's own ledger card

`lib/loanLedger.ts`. 🚨 **The positive row on a loan's own ledger is a derived view of the existing
`loan_payment` transaction, never a second stored one.** One payment is one stored row, shown twice
— negative on whatever funded it, positive here. **Nothing in that file writes a transaction, and
nothing should ever be added that does**: every path that already sums `loan_payment` rows would
then double-count, and each one missed is a silently wrong number in a live app holding real data.
This is the same display convention the credit-card list and the Joint/Pot ledgers already use.

---

## 18. The credit-card engine

`lib/creditCards.ts`. **This is the single most fragile area of the app.** One reported symptom —
"balance never reaches zero" — took five separate fixes, each a genuinely different mechanism. Run
the **full** verify sweep after any change here.

### The balance is derived, not stored

`card.currentBalance` is a **stated anchor** as at `card.balanceAsOfDate`, changed only by the
person editing it. What the card owes right now comes from `cardBalanceAsOf()`, which replays
interest and card activity forward from that anchor. Card activity dated *before* the anchor is
ignored — it is already in the figure.

Two kinds of function live here and are kept apart:

- **Pure schedule generation** (`generateMinimumPaymentTransactions`) — the generator contract.
  Produces pending rows; does not touch `currentBalance`.
- **Recording functions** (`recordCreditCardSpend`, `recordCreditCardLumpPayment`) — for things
  the person is telling the app already happened. **Neither writes to `currentBalance`.**

### Two balances are tracked

`workingBalance` (the true running balance, clamped to 0) and `statementBalance` (what the minimum
is sized off, deliberately lagged on a statement-window card, and deliberately unclamped). **They
can legitimately diverge**; a fix that reasons about only one is incomplete.

### The five mechanisms behind "never reaches zero"

| # | Mechanism |
|---|---|
| 1 | `NEGLIGIBLE_BALANCE` (£0.02) — a tiny residual is a stable rounding fixed point under a `balance <= 0` guard |
| 2 | Amortisation deadlock — a rounded percent-minimum that does not cover the cycle's interest |
| 3 | `workingBalance` vs `statementBalance` diverging permanently on a windowed card |
| 4 | Interest-free grace on new purchases, plus two regressions its own fix introduced |
| 5 | The deadlock guard force-paying off **genuine** debt traps — narrowed to fire only when *rounding*, not payment policy, erased the progress |
| 6 | `rangeStart` landing on an already-cleared payment date, so that payment is applied twice: once in the opening `cardBalanceAsOf` (`t.date <= asOfIso`, inclusive) and once as that cycle's own charge (`paymentDate >= rangeStart`, also inclusive). Two inclusive comparisons meeting. Fixed by starting the simulation the day **after** a payment already inside the opening balance — and the guard now lives **inside `generateMinimumPaymentTransactions`**, so no caller can reintroduce it |

**Three things about mechanism 6 that cost real time. Do not re-derive them:**

- **`storedDates` filters the display row, never the deduction.**
  `buildCreditCardMinimumChargeRows` discards the duplicate generated row via
  `.filter(t => !storedDates.has(t.date))` — but that runs *after* the generator returns, by which
  point the duplicate deduction has already corrupted the running balance every later cycle is
  computed from. A fix built on the assumption that this filter suppresses the re-simulation would
  double-correct.
- **A statement window masked it by cancellation, not protection.** `statementBalance` opens from
  the previous close and is unclamped, so the doubled payment sits as a legitimate overpayment
  credit and nets out when the delayed spend's window closes. **There is no protective mechanism in
  the windowed path — don't go looking for one.**
- **The two clamping rules decide the symptom.** `workingBalance` is clamped to 0, so a
  100%-minimum card swallows the whole residual and generates nothing further (loud). A
  fixed-minimum card just loses one instalment off the end (quiet — it passed two rounds of
  review). This is why `sum(pending) === live balance` is the assertion that matters and "does a
  row appear" is not.

### Other structural traps

- 🚨 **`withLiveBalance` output must never be fed back in.** It updates `currentBalance` but leaves
  `balanceAsOfDate` at the original anchor, so `cardBalanceAsOf` /
  `generateMinimumPaymentTransactions` replay the same activity a second time and double it. Two
  real call sites did exactly this. Pinned by `verify-credit-card-live-balance-misuse.ts`.
- 🚨 **A simulation must never re-apply a transaction already folded into its own opening
  balance.** Whenever a replay starts from `cardBalanceAsOf(x)`, everything dated on or before `x`
  is already in that figure.
- **A window boundary that depends on time of day is a latent seasonal bug.**
  `new Date('2026-09-14')` is 01:00 in BST but 00:00 in GMT, so a `>=` against a locally
  constructed midnight flips behaviour twice a year. Compare window boundaries on **ISO date
  strings**.

### Cards use their own periods

> 🚨 **HARD RULE.** A credit card's periods come from its own `paymentDayOfMonth` and statement
> window, with the payment due date as the **last day of the cycle**. Every other card type
> (Personal, Joint, Household, Pot, Savings Pot) follows the **household pay cycle**. Never align a
> credit card to the household cycle, and never align the others to a card.
> `creditCardCyclePeriods` is confirmed working and must not be changed.

A statement window also changes which cycle spend belongs to: spend inside a window is due on the
payment date **after** that window closes. Without a window, spend counts toward the very next
payment date with no lag.

Two figures once documented as constraints were re-measured after the mechanism-6 fix and found to
be free choices: a statement window does **not** need to close after the payment date (all 28
closing days reconcile), and `creditCardCyclePeriods` has **no** due-date off-by-one.

### A card's minimum can be paid from a Pot

`CreditCard.location` / `potId` (absent = Personal), changed from a chosen payment exactly like a
loan.

- **Only the minimum payment moves.** Logged/lump payments and Clear stay Personal.
- **Stored minimum payments have no `sourceType`**, so they are matched by `creditCardId` +
  `type: 'credit_card_payment'` + `!sourceType` — never by `sourceType`/`sourceId`.
- Every generator caller filters by the row's location.
- **Always pass the full `data.transactions`:** the balance simulation must see every payment,
  whatever funded it.

---

## 19. Pots, savings pots and interest

**`Pot` and `SavingsPot` are different entities with separate id spaces**, and conflating them
would make a stray cross-lookup a silent bug. A `Pot` is the thing bills, loans and card minimums
are *paid from*; a `SavingsPot` earns interest and has a target.

**The cash-out event is the deposit, not the payment.** A pot-funded `bill_payment`/`loan_payment`
does **not** get its own transaction type — it reuses the existing one and carries
`location: 'pot'` + `potId`. That keeps every place that already asks "what kind of thing is this"
(category grouping, icons, Bills filtering) working unchanged; only *where* it is routed changes,
not *what* it is.

**A pot's balance folds transactions**, it is not a stored field. `potBalanceAsOf` /
`savingsPotBalanceAsOf` walk from `openingBalance` at `openingDate`. **Nothing before `openingDate`
is ever considered**, and any new consumer must clamp to it or it will show money before the pot
existed.

### Savings interest

`lib/savingsInterest.ts`, two conventions:

1. **`aer_credited`** — the bank quotes an AER and a crediting frequency. Interest for a period is
   calculated against the balance **as at the start** of that period and credited at the end.
   Cheap, but slightly wrong for a pot with mid-period movements: a deposit on the 15th earns
   nothing until the following crediting date. **That is the trade-off, not a bug.**
2. **`daily_accrual_monthly_credited`** — the realistic convention: a daily rate accrues against the
   actual balance on each day, replaying every deposit and withdrawal, credited monthly.

Interest is `type: 'savings_interest'`, `direction: 'in'`, and — like `credit_card_spend` — it does
**not** touch the personal cash balance: it is the bank's money moving inside the pot.
`SavingsPot.interestDestination` can route it elsewhere, which is the only case where a
`Transaction.location` is `'savings'`.

**Editing an interest payment.** `overrideSavingsInterest` edits the stored payment for that date
when one exists (matched by `isStoredInterestFor`, whatever its `sourceType`), and otherwise writes
an entry in `SavingsPot.interestOverrides` for a payment not yet due. The generator gives an
overridden payment the same `sourceType: 'savings_pot'` and `sourceId` as a computed one, so it is
stored once, as `auto:savings_pot:<pot>:<date>`, when its date arrives. It also skips any crediting
period that already has a stored payment on any day inside it, the same day included.

> 🚨 **An overridden payment with no `sourceType` is stored again on every auto-clear pass.**
> `dedupeKey` returns `null` for it, so auto-clear never recognises the stored copy; and auto-clear
> runs on every data change, so each copy triggers the next, without end, while the original
> payment stays beside them. `removeDuplicatedInterestOverrides` (run by `autoClearDuePayments`)
> removes copies already stored: for a date with an override and more than one stored payment it
> keeps the auto-cleared row at the override's amount and removes only source-less rows of exactly
> that amount. `verify-savings-interest-override-once.ts`.

### The Coin Jar's restrictions

A Coin Jar (`Pot.isCoinJar`) has no ring, no target, no recurring deposits, funds no bill, loan or
card payment, and has no ad-hoc spending out of it. Those are enforced **in the generators in
`potLedger.ts`, not only in the pickers**, because "a hidden picker entry is not enforcement": a
hand-edited backup can point a bill at the jar and the pickers can do nothing about it.

`fundablePots` filters the funding pickers and is deliberately **not** applied to transfers, the
Wallet stack or rebalance targets — transfers in and out are allowed, and a jar you cannot empty is
a trap.

> 🚨 **The "What this pot pays" checklist is a picker too, and it was missed.** It does not go
> through `fundablePots` — `potEligibleItems` in `Salary.tsx` builds its own list from the
> templates and loans directly — and it is the most direct route in the app to pointing a bill at a
> pot: one tap, no location flow. **When adding a restriction, grep for every list built locally,
> not only the ones going through the shared helper.**

**Why a Coin Jar's opening balance is editable when no other pot's is:** every other pot's
`openingBalance`/`openingDate` pair is a one-time creation-only anchor, because you state it on the
form that creates the pot. **A Coin Jar is created by a switch, not a form**, so it never got that
chance. This is not an inconsistency to tidy up.

---

## 20. Transfers

`lib/transferLedger.ts`. One `Transaction`/`RecurringTemplate` shape (`type`/`kind: 'transfer'`)
covers every combination of current account / savings pot / joint account / pot, one-off or
recurring. It supersedes six older types, which remain in the union only so persisted backups still
load.

**`fromLocation` / `toLocation` are the authoritative sides.** The flat `potId` / `savingsPotId`
columns are convenience denormalisations that cannot represent both ends of a Pot→Pot transfer and
are **not trustworthy for membership questions**. `potLedger.ts` and `savingsPotLedger.ts` read
from/to directly for exactly this reason.

When `'personal'` is one of the two endpoints — the overwhelmingly common case, and always true for
anything logged through the Salary Sorter — the row also carries `location: 'personal'`,
`ownerId: <primary person>` and a `direction` derived from which side personal is on, which is what
lets it flow through the existing personal-ledger machinery unchanged. A direct transfer with **no
personal leg** (Pot ↔ Pot, Savings ↔ Joint) gets `location: 'joint'` or `'pot'` instead, which is
what correctly keeps it off the personal ledger. `locationTypeForTransfer` resolves to
`'personal'` whenever personal is *either* endpoint.

**🚨 A transfer's `location` is DERIVED, and is re-derived on every load.**
`reconcilePersonReferences` (`lib/household.ts`) sets every transfer template's `location` from its
endpoints (`deriveTransferLocation`), so a template stored with the wrong value heals rather than
staying on the wrong ledger. Two mechanisms once stored the wrong value:

- **`fallBackDanglingPot` must never touch a transfer.** It turns a `location: 'pot'` item whose flat
  `potId` is missing into `'personal'` — right for a bill paid from a deleted pot. A transfer
  template's flat `potId` is *always* empty (its pot lives on `transferFrom`/`transferTo`), so every
  Savings → Pot, Pot → Pot and Pot → Savings transfer was rewritten to `'personal'` on every load.
  The generator gives a transfer `direction: 'in'` whenever personal is not its source, so the
  personal projection booked it as **income** to the current account, while the pot and savings
  ledgers (which read the endpoints) stayed correct. From its first due date `autoClear` would have
  written it down as a permanent cleared row on the current account. Transfers are checked endpoint
  by endpoint in `fallBackDanglingTransfer` instead.
- **An endpoint edit must re-derive.** `updateRecurringTemplate` re-derives `location` and
  `categoryId` when `transferFrom`/`transferTo` change, and `updateTransaction` passes a transfer
  whose endpoints changed through `retargetTransferRow` (`transferLedger.ts`; also used by the delete
  guard), which re-derives `location`, `direction`, `categoryId` and the flat pot ids. Merging the new
  endpoints alone left an edited transfer on the ledger of its old route.

`verify-transfer-location-derived.ts` runs the first real file with such a transfer
(`finance-ledger-backup-2026-10-05-mum.json`); nine of its checks fail on the old code, and two
controls (a bill paid from a deleted pot still falls back; a transfer into a deleted pot is still
switched off) pass either way.

**🚨 A payday-following transfer lands on its OWNER's payday, whoever is looking.** A
`followsPayday` / `followsCycleStart` template's dates come from `payCycleForTemplate(template,
payCycles, fallback)` (`schedule.ts`), never from "the primary person's cycle". In a two-person
household those are different days, and using the viewer's does not drop the transfer, it **moves**
it. That is far harder to spot. The pot generators (`generatePotDepositTransactions`,
`generatePotWithdrawalTransferTransactions`) therefore take **every** person's cycle and resolve per
template, with the pot's owner as fallback, so no caller can pass the wrong one. The real case
(2026-09-25) was Adam's £256.03 Bills deposit, due on his payday of 30 September, generated on
Ella's payday of 8 October. The server alert then reported the pot £225.00 short on 1 October.
A pot is shown only to its owner, so no screen ever showed it; only the household-wide alert did.
Expenses' recurring-transfers list, which shows everyone's transfers, previews each on its owner's
cycle for the same reason. `verify-pot-transfer-owner-cycle.ts` runs both people as primary.

---

## 21. Round-ups and the Coin Jar

`lib/roundUp.ts`. A £7.50 card shop is **stored as £8.00**, remembering it came from £7.50. The
50p funds a pot called Coin Jar. £7.50 leaves net worth; 50p moves.

**The predicate, in full** (`shouldRoundUp`), every clause with its own control in
`verify-round-up-predicate.ts`:

```
!roundUpSkipped
  && type === 'expense' && paymentMethod === 'card' && location === 'personal'
  && !creditCardId && roundUpEnabledOn(payCycle, t.date) && uplift > 0
```

Card expenses only. Not cash, not a bank transfer, not a bill, loan payment, credit-card payment or
card spend, and nothing located in a pot or the joint account. An exact pound is not rounded — that
falls out of `Math.ceil` returning the same pound. `!creditCardId` is belt and braces: a card charge
is `credit_card_spend`, never an expense, but the edit path can still attach a card id.

> 🚨 **THERE IS NO SECOND TRANSACTION, AND THE UPLIFT MUST NEVER REACH PERSONAL CASH TWICE.**
> `amount` is *already* £8.00, so every existing reader — the ledger, every projection, every total
> — is correct **untouched**. The danger is a well-meaning addition: wire the uplift into the
> personal ledger "so it balances" and a £7.50 shop takes £8.50 out of cash.
> `verify-coin-jar-balance.ts` measures the move against a rounding-off control.

The jar's balance is the sum of `amount − roundedFrom` over rows naming it, folded in **inside
`potBalanceAsOf` itself** rather than at the call sites, so a caller cannot forget it and report an
empty jar. **Delete the expense and the credit goes with it, automatically, because it was never a
row.**

**Editing recomputes, from the REAL price.** The edit forms seed their amount field from
`roundedFrom ?? amount`, so a £7.50 shop stored as £8.00 opens at 7.50 — seeding from `amount`
would ratchet the row up a pound on every save. This does not contradict "a switch never rewrites a
stored row": `roundUpEnabledOn` resolves against the **row's own date**.

**The per-transaction opt-out is stored, not inferred.** On a saved row, "was not rounded" and "was
deliberately not rounded" are indistinguishable — both simply lack `roundedFrom` — and
`roundUpFields` recomputes from the rules every time a row is saved. Without
`Transaction.roundUpSkipped`, editing the note on an excluded row would silently round it after
all. `shouldRoundUp` checks it **first**. It is offered whenever a Coin Jar exists, rounding is on
for that row's own date, and the row is a card/personal/ad-hoc expense — deliberately **not** gated
on the amount, so it cannot blink in and out as a figure is typed, and still offered on a row that
has already opted out, or there would be no way to opt back in.

**The switch's effective-from is a DATE, not a payday** (2026-09-22). It once borrowed the pay
cycle settings' payday picker, which it sat next to. Adam: *"it should be a date picker... which
doesn't affect the salary."* The *rules* were always right — `roundUpEnabledOn` resolved correctly
against whatever date was chosen — so nothing about the history, the boundaries or any stored row
changed; only the control did. **A payday change keeps the payday picker**, because it re-dates
stored salary; a round-up switch is instantaneous and re-dates nothing, so any date will do.

> 🚨 **The borrowed picker was not just the wrong wording — it broke the switch for a person with
> no salary configured.** The date step renders one button per occurrence, so on the Coin Jar they
> got a sheet with no options at all; and from the pay cycle settings the toggle *silently did
> nothing*, because `handleSave` read `if (roundUpChanged && paydayOccurrences.length > 0)` — the
> flow never opened, `onChangeRoundUp` was never called, and the draft died on close, directly
> beneath a comment claiming the step could not be skipped. The guard is unconditional now.
> `verify-round-up-date-picker.ts` reproduces the old guard as its control.

**The toggle's home is derived from whether the jar exists:**

| State | Where the toggle is |
|---|---|
| No Coin Jar yet | The person's pay cycle settings (the Wallet cog) |
| Coin Jar exists | The jar's own expanded form; settings shows a one-line pointer |
| Jar deleted | Back to pay cycle settings, and rounding is switched **off** |

> 🚨 **Deleting the jar must also switch rounding off, and that is why the arrangement is safe.** A
> Coin Jar is an ordinary `Pot` to `SwipeToDelete`; a toggle living only on the pot would become
> unreachable the moment the jar was deleted, and `roundUpEnabled` would sit at `true` while
> `coinJarForOwner` returned `undefined`. The switch would read "on" and do nothing.
> `removePot` therefore applies `applyRoundUpChange(cycle, false, today)` when the pot it is
> deleting is a jar. The delete is dated and recorded in the history like any other switch, so the
> window rounding *was* on for is preserved.

**Whose jar:** the expense's own `ownerId`, gated on that person's own switch. There is no
household-wide jar.

### Recurring transactions round too

A `kind: 'transaction'` recurring card expense rounds by the same predicate, occurrence by
occurrence, against the switch on **that payment's own date**. `roundRecurringOccurrences`
(`roundUp.ts`) applies `roundUpFields` to the rows `generateTransactionsForTemplate` produces, and it
is called in the three places a recurring occurrence becomes a figure: the personal projection
(`projection.ts`), materialisation (`autoClear.ts` Step 2) and the Coin Jar's own projection
(`generatedCoinJarCreditRows` in `potLedger.ts`).

- **Rounded ahead of its date**, as a future-dated one-off is rounded the moment it is saved. The
  projection, the statement and the jar agree before the payment, and nothing moves on the day it
  clears, because the stored row is the row the projection showed.
- **The jar's preview credit dedupes against stored rows** by `dedupeKey`. A stored occurrence's
  credit already comes from `coinJarCreditRows` over the stored list; counting the generated one too
  would credit the same 50p twice.
- **"Not this one" is stored at two levels**, never inferred (the reason is the per-transaction
  opt-out's, above): `RecurringTemplate.roundUpSkipped` is the standing choice, effective-dated
  exactly like the amount (`roundUpSkippedEffectiveFrom` / `roundUpSkippedHistory`, walked by
  `resolveTemplateRoundUpSkipped`), and `RecurringOccurrenceOverride.roundUpSkipped` is one payment's
  choice either way, which beats it (`resolveOccurrenceRoundUpSkipped`). The generator carries the
  resolved choice on each row as `roundUpSkipped`.
- **Where it is set:** the add wizard's final *Round up?* step (same rule as the one-off wizard's);
  the expanded form's checkbox, which goes through the *just a single payment / every payment from
  then on* flow (`applyTemplateSingleOccurrenceRoundUpChange` / `applyTemplateRoundUpChange`); and a
  toggle on each payment under *Manage upcoming payments* (`PausedOccurrencesControl`'s `roundUp`).

> 🚨 **The reconciler compares a materialised row's PRICE, never its amount.**
> `reconcileRecurringTemplateTransactions` repaints a stored occurrence from the template. A rounded
> row stores £8.00 for a £7.50 price, so comparing the price against `amount` sees a change on every
> load: assigning the price would reset the row to £7.50 and strand its `roundedFrom`, and
> re-rounding it rewrites every rounded row on every load. It compares against `unroundedAmount(t)`
> and recomputes rounding **only when the price or that payment's choice changed**, which is also
> what keeps a payment that cleared before recurring rounding existed exactly as it cleared.

> 🚨 **…except a row whose rounding contradicts itself, which is recomputed.** A build from before
> recurring rounding existed reconciled by assigning the price to `amount` and left `roundedFrom`
> behind, so a synced £7.00 row became **£6.99 "rounded from £6.99"**, crediting the jar nothing.
> Its price still matches the template and its choice has not changed, so the rule above would leave
> it broken on every load forever; only toggling that payment's round-up off and on (two choice
> changes) forced a recompute. `roundUpBroken(t)` — `roundedFrom` is set and `amount` is not what it
> rounds to — counts as a change, and the row is repaired on the next load of any current build.
> **It cannot repair a row an old build stored with no rounding at all**: that is indistinguishable
> from a payment that cleared before recurring rounding existed, which must stay as it cleared. Every
> device on the current build (the Wallet page's build stamp, §25) is what prevents that case.
> `verify-round-up-repair.ts` fails on the previous comparison.

> 🚨 **Three functions rebuild occurrence overrides field by field** — `setPausedTemplateOccurrences`,
> `applyTemplateAmountChange` and `applyTemplateScheduleChange`. Each must carry `roundUpSkipped`, or
> pausing a different payment silently drops a payment's round-up choice. A schedule change also
> moves the standing choice's boundary with its payment, exactly as it moves the amount's.

`verify-round-up-recurring.ts` (on the real PROD file's Coin Jar): rounding ahead of time, single and
from-then-on opt-outs, a stored payment left untouched on a second load (the control that restores
the old comparison fails it), no retroactive rounding, and the overrides surviving each rewrite.
`verify-round-up-repair.ts`: a row left broken by an old build is repaired, and one stored unrounded is not.

---

## 22. The joint account and the household

Three files, three different questions:

- **`jointAccountLedger.ts`** — the joint account's **own** ledger. A real account with its own
  reconciled opening balance and date, fed by every joint-location template/loan occurrence and
  every hand-logged joint transfer. Its `jointAccountSignedAmount` derives the sign from
  from/to, since one `transfer` type can now mean an inflow or an outflow.
- **`jointLedger.ts`** — cost *splitting*. `personShareOfJointAmount` is the maths;
  `generateJointContributionTransactions` builds synthetic personal-scoped rows for one person's
  share. Those used to be folded into the Personal ledger and that was **deliberately reversed**:
  the Personal ledger shows nothing about joint bills at all. Its only remaining consumer is the
  Salary Sorter's suggested joint top-up, a pure calculation never displayed as a transaction.
  `computeJointSummary` is the Joint card's own view.
- **`householdLedger.ts`** — the Household card: **each person's own personal picture only**. No
  joint bills, and no synthetic per-person share of one.

**Assumption, unchanged from the pre-rebuild app: every joint item splits between exactly two
people.** `payee` + `payeeSharePercent` is a two-way split by construction. Three or more people
are not modelled.

**Household and Joint share ONE "Group by Person" implementation.** Both render it as
`CycleGroupedList groupByPerson` → `PersonPills` (cycle-outer, person-inner). They differ only in
the `buildPersonGroups` they pass and in `amountSign`. **A change to either card's Person view must
be checked on the other.**

`buildHouseholdPersonGroups` attributes a row by **object identity** to the projection it came
from, because the combined list is `personProjections.flatMap(pp => pp.transactions)`. That is what
makes a cycle's pills sum to its ungrouped total by construction. **Do not "simplify" it into an
`ownerId` lookup, and do not clone rows** between `computeHouseholdProjections` and the list —
`ownerId` is only a fallback. A pill's figure is that person's **net for the cycle**, not a balance;
that meaning deliberately changed from the old `clearedBalance` view.

**`reconcilePersonReferences`** (`lib/household.ts`) is the load-time self-healing backstop for
imported or old data — a dangling reference is hidden, never deleted.

---

## 23. Projection and the running balance

`lib/runningBalance.ts` owns the sign convention: `signedAmount(t)` is the one place `direction`
becomes a number for the personal ledger, and `isLedgerTransaction(t)` filters out everything that
never touches personal cash (`credit_card_spend`, `savings_interest`, anything located in a pot or
the joint account) **up front**, so callers cannot accidentally include one by forgetting a check.

`lib/projection.ts` combines cleared rows with generated future occurrences up to a horizon
(default: the end of the current pay cycle; extendable to three cycles), dedupes the generated
against the stored, and returns one figure plus one list. `computeProjectionToDate` is the
date-specific variant the What-if purchase action uses.

`lib/cycleSummary.ts` is the pop-down breakdown behind the Personal and Joint heroes — income vs
outgoings vs what is left. It lives in `lib` rather than `Home.tsx` precisely so a verify script
can assert it.

`lib/averageSpendForecast.ts` projects a placeholder ad-hoc spend figure, Personal and Joint only,
from ad-hoc `type: 'expense'` rows (never bills, loans, card spend, recurring templates or income).
It is then reduced by whatever real ad-hoc spend already sits in that cycle. **The window's end is
today, not the last matching transaction's date**: no-spend days between the last transaction and
today pull the rate down, and excluding them would flatter it.

**Two methods produce the figure, chosen automatically. There is no user-facing setting.**

| Method | When | What it is |
|---|---|---|
| **Median** | the week-aligned window spans `MEDIAN_SPEND_HISTORY_DAYS` (42 = 6 whole weeks) | the **median of the window's own per-week totals**, scaled by `cycleDays / 7` |
| **Mean** | below that bar, or whenever the median is £0 | the pooled daily rate — total matching spend / window days — scaled by the cycle's own length |

A mean is one unusually large week away from being skewed: a single big one-off — a gift, an
appliance, a rare big shop — pulls **every** future cycle's forecast up until it ages out of the
window. A median of several weeks' own totals ignores that week rather than being dragged by it.

**The two thresholds are independent and both matter.** `MIN_SPEND_HISTORY_DAYS` (14) is unchanged
and remains the only gate on showing a forecast **at all**; 42 decides only **which method**
produces the number. Two or three weeks is not enough to *have* a middle one — picking one of three
numbers is not materially different from the mean over the same tiny sample, and arguably worse.

🚨 **The median is of per-WEEK TOTALS, never of transaction amounts.** A median of individual
amounts answers a different question entirely (the typical size of a shop, not the typical weekly
outgoing), ignores how *many* shops a week contains, and would look entirely plausible while being
wrong. Weeks with no spend are real £0 buckets and are kept.

🚨 **A £0 median falls back to the mean.** Someone who shops once a month has four £0 weeks out of
six, so their typical week genuinely is £0 — and `buildForecastByCycle` drops any cycle whose
average is `<= 0`, so without the fallback their forecast row would silently **disappear** the day
they crossed 42 days, with no release to blame. `spendForecastMethod` reports the method that
actually **ran**, not eligibility, so a mean-derived figure is never captioned as a typical week.

🚨 **`forecastSpendForCycle` is not forked.** Both methods feed it a different
`averageForThisCycle` and nothing else. Duplicating it per method is how the two paths would drift.

**Why two adjacent cycles show different forecasts with nothing scheduled** (asked twice during the
2026-09-23 UAT, so it is written down here). The forecast is not a scheduled item — it is a daily
rate. A £120 typical week is £17.14 a day, so a 30-day cycle forecasts £514.29 and a 31-day cycle
£531.43. The difference is *exactly one day*. Pay cycles genuinely run 28–31 days, so a flat
monthly figure would over-forecast short cycles and under-forecast long ones. The tell is that two
non-adjacent 30-day cycles show **identical** figures.

### The forecast carries forward — `lib/cycleForecastChain.ts`

`buildCycleForecastChain` owns the cycle-grouped ledger's closing-balance chain. It lives in `lib`,
not in `Home.tsx`, so `verify-cycle-forecast-chain.ts` can assert it — the same reason
`cycleSummary.ts` does.

**The invariant: the final cycle section's closing balance equals the hero's "projected" figure.**
The hero computes `projectedBalance - forecastTotal`, summing *every* cycle's forecast, so the two
are the same quantity by construction.

🚨 **The bug it exists to prevent** (live 2026-09-14 → 2026-09-23). The fold re-based each cycle
on the raw running balance and subtracted only that cycle's **own** forecast:

```ts
const realClosing = upToEnd.length > 0 ? upToEnd[upToEnd.length - 1].running : carried
```

`carried` held the adjusted figure but was only **reached** when no real row was dated on or before
that cycle's end — and on a real ledger the projection generates future bills and salary, so
`upToEnd` was never empty. Every closing was overstated by the sum of all **earlier** forecasts,
growing each cycle. On a real backup the hero said −£866.80 while the final section said
**+£2,275.97**: £3,142.77 apart, opposite signs. It was invisible for nine days because real bills
and salary move each cycle's balance enough that every figure looks plausible on its own — it was
caught on a synthetic fixture whose future cycles had no real rows, where the repeated numbers stood
out.

🚨 **Row-level running balances are offset too, not only the closings.** Otherwise a cycle's last
row minus its forecast row stops equalling its closing balance, which is the sum a person does by
eye. 🚨 **And the no-rows branch must not double-subtract:** `carried` is already fully adjusted.
That is the obvious-looking wrong fix.

`SavingsPotCycleGroupedList` has the same fold but no forecast, so it is deliberately untouched.

> **The home page ledger is the downstream consumer of everything.** Bills, Loans, Borrowing,
> Transactions and Wallet all write into state the Home hero cards render. **Any engine change must
> be verified on Home too, not only on the page that owns the feature.** A fix that looks right on
> Borrowing and wrong on Home is not finished.

---

## 24. Module: Home

`src/pages/Home.tsx` (~4,400 lines).

### The deck

`buildDeck(data)`, `deckEntryKey` and `heroLabel` moved to **`src/lib/deck.ts`** (2026-09-24) so the
cycle statement builds its sections from the SAME list the Home page swipes through — see §46. A
statement with its own list of card kinds would silently stop matching the app the first time one was
added, and nothing would fail.

`buildDeck(data)` returns the canonical order: Personal, Joint*, Pots*, Credit Cards*, Loans*,
Savings Pots*, Household*. `deckEntryKey(e)` gives each entry a stable string key, needed because
the wallet stack's MRU reorder tracks *which entries* were tapped across renders, not their
(unstable) index. `backToFront` is re-derived every render from the canonical order plus the MRU
pointer: never-selected entries keep `buildDeck`'s relative order; ever-selected entries follow
recency, most recent frontmost. An entry removed from `buildDeck` (a deleted pot) simply cannot
appear and is filtered out of the MRU the same render.

Visibility: Joint needs two people **and** a joint item; Household needs two people; credit cards
and pots are scoped to the primary person's own active ones; a loan card's visibility is
`isLoanCardVisible`'s call in `loanLedger.ts`, not re-derived here.

### The hero figures

`pendingNetTotal` is the **net** of everything still pending inside the horizon — outgoings
negative, income positive. It deliberately replaced an outgoings-only version: logging a +£100
transfer moved Projected and appeared in the list, but Pending did not budge, which reads as the
app having missed the entry. Netting them makes the hero self-consistent — **Current + Pending is
exactly Projected, for every horizon** — which is a stronger property than the old label precision
was worth. There is no double counting: Projected is computed independently in `projection.ts` and
never reads this function.

`amountSign` is threaded as an override throughout, so a non-personal ledger with its own
type-derived convention (`potSignedAmount`, `loanSignedAmount`, `jointAccountSignedAmount`) reuses
the same list components.

### The stack figure

While the wallet stack is fanned out, each card **behind** the front one shows its current figure on
the card-type row, left of the type ("£1,000.00 Savings"): the first row of that card's hero —
Current balance, or what is owed **today** for a credit card or loan. `WalletStack` provides
`StackSliverContext` to the back cards only; `BankCard` reads it and renders its `sliverValue`. The
front card, a single card and the collapsed stack never show it.

> 🚨 **Hiding is instant; only showing is animated, after the fan-out.** The strips shrink over
> 0.5 s on collapse, so a figure that fades out is seen sliding under the card in front.
> 🚨 **The figure is never truncated.** A clipped amount reads as a different amount ("£10,643." for
> £10,643.36). While it shows, the name is held to one line so the type row stays inside the strip.
> `verify-hero-sliver-value.ts`.

### Grouping

`groupingCategoryId(t)` is **not** `t.categoryId`. It is the bucket a row's amount counts toward in
the category view, while the row itself still shows its own real category:

- `loan_payment` → the seeded Loan category
- `credit_card_payment` / `credit_card_spend` → `CREDIT_CARD_CATEGORY_ID`
- a Pot's own deposit/withdrawal/transfer → `pot:<id>`, a synthetic key so a pot named the same as
  a real category can never merge with it
- a Savings Pot's own rows → `savingspot:<id>`
- everything else → its own `categoryId`

> A `paymentMethod: 'card'` row with **no** `creditCardId` is a **debit** card payment and falls
> through to its own category — it used to fold into the Credit Card bucket regardless. A genuine
> credit-card entity row is still caught above by `type`, which is what actually identifies it.

`iconPotOrSavingsPotFor` reuses that exact resolution for the single-row icon case, so a transfer
shows the specific pot's chosen icon rather than a generic "Savings" one.

### Controls

`DeckControls` is a horizon pill plus one **Filters** button. `activeFilterLabels` summarises what
is on as chips; `resetToDefault` restores the lot. **The horizon is a pill, not a filter** — it is
deliberately absent from both. `canShowCycleTotals(entry, horizon, grouping, order)` gates the
cycle-totals view, and `cycleTotalsActive` is gated by the same predicate that decides whether the
toggle is even offered, so a value left switched on from an earlier card cannot silently reshape a
view whose control is hidden. A control that does not apply says why ("A loan only has repayments
going one way", "No spend history yet to estimate from").

**The view lasts until the app is reloaded.** Which card is in front, the horizon and every filter
toggle live in `useAppSessionState` (`lib/appSessionState.ts`), not `useState`: module memory that
survives the router unmounting Home on a tab change and resets on a fresh load, so the defaults
above are what a newly opened app shows. 🚨 **Not `localStorage` or `sessionStorage`** — both
outlive a reload (sessionStorage too, for an iOS Home Screen app restored from the background), so
the default view would stop being the default. A toggle added later with plain `useState` would
quietly reset on every visit again; `appSessionState.test.tsx` checks every one goes through it.

### The list renderers

`CycleGroupedList`, `DateOrderedList`, `AmountOrderedList`, `CategoryGroupedList`,
`DirectionGroupedRows`, `PersonPills`, `CreditCardCycleGroupedList`, `SavingsPotCycleGroupedList` —
each taking the same `amountSign` override. `TransactionRow` is the single row.

### Detail sections

`PersonalDetail`, `JointDetail`, `HouseholdDetail`, `PotDetail`, `SavingsPotDetail`, `LoanDetail`,
`CreditCardDetail` — one per deck kind, rendered below the deck for whichever card is active.
`SalaryBreakdownCard` and `JointBreakdownCard` are the pop-down breakdowns, and exist only for
those two faces because no other card has a salary-vs-outgoings picture.

---

## 25. Module: Wallet

`src/pages/Salary.tsx` (~5,400 lines) — the biggest file in the app. Five `CollapsibleSection`s:
**Salary**, **Pensions**, **Savings**, **Pots**, **Joint Account**, plus Manage people, Rebalance
all accounts and Backup.

Key internals:

- **`transferLocationOptions`** is built **once** here from `lib/transferLedger.ts` and threaded
  down into every deposit/withdrawal/recurring wizard on the page, rather than each row rebuilding
  it — the same options the Transactions page's Transfer pill builds, shared so the two cannot
  drift.
- **`SalarySetupForm`** is the one-time setup, replaced for good by `PayPeriodsSection` once saved.
- **Cards open sheets (§8), with one exception.** A pay period, pension, savings pot, pot and the
  joint account open a `RowSheet` (the joint account's is `JointAccountSetupModal`, same shape, with
  an X on its closeable edit path only — first-time setup is not dismissable). Pots and savings pots
  keep their deposit/transfer buttons on the card; only the edit form moves into the sheet.
  🚨 **The salary card itself expands in place, open on the primary person on arrival and after an
  import**, so the pay periods are in view the moment Wallet is opened; each pay period then opens
  a sheet. As a sheet it would hide them behind a tap and, opening on arrival, cover the page.
  `verify-salary-sheets.ts`.
- **`PayPeriodsSection`** lists the next four periods plus a collapsed history, both tapping into
  the **same** `PeriodEditor` — identical for upcoming and closed periods, same breakdown, same
  fields, same "+ Add bonus", one Save, with the scope-confirm modal for upcoming periods only.
- **`PayCycleSettingsModal`** (the cog) holds payday, weekend adjustment, budgeting cycle start,
  opening balance, round-ups (while no jar exists) and the Salary Sort basis. It is behind a cog
  because it is set once and rarely touched.
- **`PayScheduleNeededCard`** / `NextPayDateField` is what appears when frequency and schedule
  disagree (§14) — the app asks rather than guessing.
- **`SalarySortModal`** is the sort flow, including "Already sorted" conflict detection.
- **`SavingsPotForm`** carries the interest method, the `InterestExplanationModal` (which spells
  out what the chosen convention will actually do before you commit to it), and the interest
  destination step.
- **`PotEditForm`** carries **What this pot pays** (`potEligibleItems`) and, for a Coin Jar only,
  the round-up toggle and the editable opening balance. `coinJarRoundUpProps` returns `undefined`
  for every ordinary pot, which is what keeps the toggle off every other pot's form; it reads the
  **jar owner's** pay cycle, not the primary person's — and the switch takes a plain date (§13),
  so a jar owner with no salary configured can still turn round-ups on.
- **`WalletBackupSlot`** (`src/components/BackupSection.tsx`, PROMPT-14 Part 1) — the Backup card
  used to be declared inline here. It is now a **shared** component behind a placement slot, because
  `src/pages/**` may not diverge and this app shows Backup & Restore in the Account modal instead.
  The slot renders the card by default and renders **nothing** under a `'account'` provider, which
  `SyncRoot` supplies — so the difference between the apps is which one renders a provider, not
  which one compiles a file. It still restores through `setData`, so it stays store-agnostic, and
  its confirm is the app's own portalled `ConfirmModal` rather than `window.confirm`.
- Several rows use a **`SavedFlash`** pulse; a brand-new pension or pot flashes on *mount* rather
  than at save time, and the Joint Account card watches for the account appearing, because its
  first creation goes through `AppGuards`' modal and there is no click handler on this page to
  hang a flash off.
- **`BuildStamp`** (`src/components/BuildStamp.tsx`) — the foot of the page reads `Build <commit> ·
  <UK build time>`, from a `__BUILD_ID__` that `vite.config.ts` writes in with `define` at build time
  (`+` after the commit marks a build made with uncommitted changes). A home-screen app that is never
  fully closed keeps running the build it last loaded, and a device's writes carry no trace of their
  build — in the sync app an UPDATE keeps the row's original `user_id` — so looking at each device's
  stamp is the only way to tell which build each one is running.

---

## 26. Module: Borrowing

`src/pages/Loans.tsx`. Two sections: **Loans** and **Credit Cards**.

`LoanRow` / `CreditCardRow` are wrappers owning the collapse-on-save and the green saved flash.
`LoanEditPanel` / `CreditCardEditPanel` are draft-then-Save panels (`draftFromLoan`,
`draftFromCard`) matching the Wallet's `PeriodEditor` shape — nothing is written until Save.

Modals: `LoanLedgerModal` (every repayment, ad-hoc overpayment and recurring overpayment with its
capital/interest split), `CreditCardLedgerModal`, `SettleLoanModal` (true outstanding balance vs
estimated settlement figure), `CalibrationModal`, `LoanOverpaymentForm` / `OverpaymentForm` (with
the recast choice), `MinimumPaymentEditor`. `CreditCardDueSection` shows the payment due with "Most
recent due" / "Upcoming due" and a **Set to Clear** action.

`LocationPickerCard` and `PersonPickerCard` are this page's local copies (§7); the skip decision
comes from `lib/pickerFirst.ts`.

> **Known, not fixed:** `buildLoanLedgerRows`' `balanceAfter` goes non-monotonic when a recurring
> overpayment falls on a different day of the month from the payment. Each row's `balanceAfter` is
> computed on the amortisation engine's within-period order (payment → one-off → recurring), but
> the recurring row is then re-dated to its own real date, which routinely lands *before* the
> payment it is aggregated into. Sorted by date the balances read 374.55 → 0 → 14.55. The Home
> page's loan trend chart avoids it by walking capital down in date order instead
> (`buildLoanTrendSeries`, pinned by a check). Fix the modal the same way if it is ever raised.

---

## 27. Module: Bills

`src/pages/Bills.tsx`. One list of `RecurringTemplate`s with `kind !== 'transfer'`. One bill is
expanded at a time (see "One expanded row at a time" under Module: Transactions).

`BillRow` → `BillEditPanel` (draft-then-Save, `draftFromTemplate`), with `FrequencyEditor`,
`PaymentMethodEditor`, `LocationEditor`, `SplitEditor` for a joint bill, the
`EffectiveDatedChangeFlow` for an amount or schedule change, and `PausedOccurrencesControl` +
**Manage upcoming payments** for per-occurrence edits.

"Just a single payment" is how a one-off is expressed — there is no separate entity for it.

### The form's starting owner is derived, never `||`-defaulted (PROMPT-16 Part D1)

`src/lib/formOwner.ts`. **On a joint item `ownerId` is `''`, and `''` is a MEANING** — "joint, owned
by nobody" — not "unset". The form used to seed its state with `initial?.ownerId || defaultOwnerId`,
and `||` cannot tell the two apart: it swallowed the `''` and substituted `data.primaryPersonId`. So
changing who "me" is made every joint bill's form report the new person as its owner.

**That value was never displayed and never saved** — `LocationEditor` hides the Owner field for a
joint item, and the save forces `''` back for `location === 'joint'` — so on its own it did no harm.
It is written down anyway because **two places disagreeing about what `''` means is how the
2026-09-22 joint-bill damage started** (§33), and the next reader of that `||` could not tell which
of the two behaviours was the accident.

`formOwnerId(initial, primaryPersonId)` states the rule once: **joint → the primary person as a
STANDBY**, used only if the user switches the location to Personal or Pot, never written as the
item's owner; **personal or pot → the item's own owner, or the primary person for a new one.**

Two traps it exists to close, both of which produce a form that looks right:

- Defaulting only when `initial` is absent still shows a person on a joint bill being **edited**.
  The condition is about the **location**, not about whether there is an `initial`.
- Making the form blank while leaving the save as it is puts the two out of step in the *other*
  direction, and the save is then right by accident. `BillOwner.test.tsx` asserts the form **and**
  the save together: no owner shown for a joint item, `''` saved with the share unchanged, and a new
  personal bill still defaulting to the primary person.

🚨 **Same class as the overdraft field found the same evening: a falsy-but-meaningful value (`''`,
`0`) rendered as "unset".** `|| defaultOwnerId`, `|| primaryPersonId` and `ownerId ||` are worth
grepping across all three apps — this is unlikely to have been the only one.

**Shared with `personal-ledger`**, which has the same form and the same trap.

---

## 28. Module: Transactions

`src/pages/Expenses.tsx`. Four tabs: **Transactions**, **Recurring**, **Transfers**,
**Overpayments**.

- **`ExpenseForm`** is the add wizard: name → amount → date → category → payment method →
  location, with a card step when the method is a card and a final `round_up` step when a Coin Jar
  exists (rounding pre-picked in coral, the same treatment "Card" gets on the payment-method step).
  The category step pre-picks from `lib/categorySuggestion.ts` — normalised name match against the
  most recent similar past transaction, run once on leaving the name step, with no index and no
  dependency.
- **`EditEntryForm`** edits any ad-hoc row, including bonus and card-spend entries created
  elsewhere, since a correction should not require re-deriving where the entry came from. The
  round-up opt-out is a plain checkbox here — *editing just loads the form, no flow*.
- **`MonthCollapsedTransactionList`** groups cleared entries by month. A cleared entry stays out
  of the folders for the edit window (§10, five days) so a payment that has only just cleared can
  still be corrected;
  that rule is `isSettled` (`lib/transferGroups.ts`), shared with the Transfers tab's Cleared group
  so the two cannot drift.
- **`TransferForm`** / `TransferRowItem` / `TransferRecurringRow` — one-off and recurring
  transfers, with the shared `TransferSteps` From/To picker, a "Swap From and To" control, and the
  follows-payday / follows-cycle-start options (mutually exclusive; `schedule.ts` checks
  `followsPayday` first).
- **`TransferFromTiles`** lays the Transfers tab out by where the money comes from; see below.
- **`RecurringTransactionForm`** / `RecurringTransactionEditPanel` / `RecurringTransactionRow` —
  the same schedule engine as Bills, generating plain expense/income occurrences, personal only.
  They use the shared `PausedOccurrencesControl`; their old per-row form wrote the same `deleted`
  override Pause writes.
- **`OverpaymentCreateForm`** / `LoanRecurringOverpaymentRow` / `OverpaymentEditForm` — one-off and
  recurring loan overpayments with the recast choice and "Manage paused overpayments".
- **`SavingsRecurringDepositRow`** / `PotRecurringDepositRow` — a pot's standing deposit, edited
  here rather than on the Wallet.

### Transfers, grouped by where the money comes from

`lib/transferGroups.ts` decides the groups; `components/TransferFromTiles.tsx` draws them. One tile
per From location in a single row that scrolls sideways, every tile closed to begin with; tapping one
opens its transfers in a panel beneath — a key, **Recurring**, then **One-off**, where pending and
recently cleared one-offs stay in view and older cleared ones fold into one **Cleared** group. Inside
a group a row names only its destination, with a dot in the destination's colour; the From is the
tile's.

- **A group is keyed on `fromLocation` / `transferFrom`, never the derived `location`.** `location`
  says which ledger a transfer is on (§"Transfers"), not where it starts: Savings → Christmas pot is
  a `pot` transfer by location, and grouped that way it sits under the pot it is going *to*.
- **It is a partition of what the page passes in.** The page has already applied household
  visibility; the grouping filters nothing, and a transfer with no From gets an "Unknown" group of
  its own rather than vanishing from the only page that edits it.
- **The tile's figure is per pay cycle**: every occurrence of each recurring transfer in its
  **owner's** cycle containing today — already cleared or still to come — via
  `payCycleForTemplate`. Not a monthly equivalent (a figure no payment ever matches), and not the
  viewer's cycle (a payday-following transfer lands on its owner's payday). A transfer whose first
  payment is in a later cycle, or whose payments this cycle are all skipped, contributes nothing,
  and a tile with nothing due reads "none due this cycle".
- 🚨 **The key and the bar show only that per-cycle money — never one-offs as a fallback.** Filled
  from one-offs when nothing recurring is due, the key prints an unexplained cleared one-off above
  Recurring on a tile that says "none due this cycle". The key is labelled *This cycle*; with
  nothing due there is no key and the bar is an empty track.
- **Colours are the locations' own**: a pot's or savings pot's `color` (its Home card), coral for
  the current account, the joint colour for the joint account.
- **A chosen tile is scrolled so its centre meets the row's**, clamped to the row's scroll range,
  which leaves the first tile flush left and the last flush right (`centredScrollLeft`). It is
  measured with `getBoundingClientRect` against the row, never `offsetLeft`, which measures from
  the nearest *positioned* ancestor — the same trap as the statement picker's lists (§"The cycle
  statement", "What proves it").
- A transfer just created opens its own group, so its row's confirmation flash is seen.

`verify-transfer-groups.ts`: per-cycle figures with known answers and an owner's-cycle control, the
partition and From-keying on three real backups, the derived-location control, the grace period, the
snap arithmetic, and the nothing-due case with no key or bar.

### One expanded row at a time

On Transactions (all four tabs) and on Bills, opening a row closes the row that was open, in the same
tap and across every list on the page. `components/OneOpenRow.tsx`: the page renders a
`OneOpenRowProvider` (Transactions keys it on the tab, so changing tab starts with every row closed);
each expandable row calls `useOneOpenRow(key)` in place of its own `useState` flag.

- **Keys carry the row's kind** (`transaction:`, `recurring-transfer:`, `bill:`, …): a transaction and
  a template can share an id.
- **A close frees the slot only if that row holds it.** A row's Save handler closes it after the
  write; without that rule a late close from a row that had already lost the slot would shut the row
  that took it.
- **Folders, the Cleared group and the From tiles are groups, not rows**, and open independently.
- Closing a row discards an unsaved edit in it, as tapping its own chevron always has: the edit form
  lives in the expanded part.
- Outside a provider a row keeps its own flag, so a row component can be reused elsewhere unchanged.

`OneOpenRow.test.tsx` — switching, the stale close, no-provider independence, and that every row on
both pages uses the shared slot (a row added later with its own flag would stay open beside others).

---

## 29. Module: What-if

`src/pages/Scenarios.tsx` + `lib/scenarios.ts` + `lib/purchaseImpact.ts` + `lib/legacyBridge.ts`.

**Two engines, on purpose.**

`lib/scenarios.ts` is deliberately **date-free**. It answers "how much does this change my
available cash per month" and "how much one-off cash does it move" — neither has a calendar in it.
It works on the pre-rebuild `AppData` shape, and `lib/legacyBridge.ts` is an **adapter** that
converts current ledger state into a synthetic, correctly computed `AppData` so the existing engine
runs against real data without being rewritten. That was a deliberate choice over rewriting ~380
lines of tested simulation logic against the new types, with real risk of subtly changing behaviour
that already works.

`lib/purchaseImpact.ts` is the date-aware half, and exists because a **purchase** is the first
action where the date *is* the question: two £400 purchases have identical monthly and one-off
impact, but one the day before payday and one the day after are completely different propositions.
It runs against the real `AppDataV2` via `computeProjectionToDate` — the same engine every Home
figure comes from.

> **Known gap, stated explicitly:** credit-card minimums *are* folded into the adapted bills list
> (so they count toward the baseline monthly outgoings) but cannot be individually **targeted** by
> a scenario action — `pay_off_loan` / `exclude_loan` / `loan_overpayment` only accept a `loanId`.
> Doing it properly means generalising `ScenarioAction.linkedLoanId` to `linkedDebtId` +
> `linkedDebtType`, a real change to the `Scenario` shape.

Actions: sell an asset, new bill, new finance agreement, salary change, buy something, lump sum
into a savings pot, withdrawal from a savings pot, change a pot's recurring deposit. `DebtCard`,
`SavingsPotCard`, `PurchaseCard` and `ImpactSummary` render the results; `MakeRealButton` converts
a scenario's overpayment into a real recurring one.

### Loan finish dates, "Balance on", and the Statement

**A loan card's "Finishes" is the date of the last row of its own statement**
(`buildLoanStatementRows` in `lib/loans.ts`, called from `buildDebtImpacts`). The card and the statement
read the same `simulateScenarioLoan` schedule, built from the card's own events
(`DebtImpact.loanEvents`), so they cannot disagree.

> 🚨 **Never gate a finish date (or anything else) on `ScenarioLoanOutcome.fullyPaidOff`.** It is
> anchored to the chronologically LAST event, and a recurring overpayment is materialised as 600
> monthly events (~50 years out), so with any recurring overpayment it is always true. Gating the
> finish date on it made every lump + recurring combination "finish" on the last lump's date: £3,600
> on 15 Feb 2027, £1,000 on 14 Apr 2027 and £450/month from 14 May 2027 on a £10,404.94 loan read
> 14 Apr 2027, while £3,595.56 was still owed on 14 May; the last payment is 14 Oct 2027.
> `verify-scenario-finish-date.ts` reproduces the old rule as its control.

**"Balance on <date>" is the balance at the end of that day** (`loanBalanceOnDay`): everything dated on
or before it, nothing after.

> 🚨 **The engine files an overpayment in its calendar month's payment entry, AFTER that month's
> payment, whichever side of the payment day it is dated** (`absorbingEntryIndex` mirrors
> `buildLoanSchedule`'s `sameMonth` match). So an entry's `balanceAfter` already includes a lump paid
> later in the same month, and a lump paid earlier in the month sits in the entry dated after it.
> Neither `scheduleEntryAsOf` (first entry at-or-after: it read a 15 Feb lump as the balance after the
> 14 March payment) nor an entry's own `balanceAfter` is the balance on a day.
> `loanBalanceOnDay` starts from the last entry on or before the date, puts back that entry's extras
> dated after it, and takes off the next entry's extras dated on or before it. The verify script covers
> a lump before, on and after the payment day.

**What an extra took off is never `overpaymentApplied`.** `buildLoanSchedule` records the full
overpayment there and then clamps the balance at £0, so the final month overstates it (£450 recorded
where £396.69 cleared the loan). `appliedExtraAt` derives it from the balance chain; the statement caps
every extra at what is owed on its own day.

**A lump that covers everything owed, dated before the final month's payment day, is the last row.**
The loan is gone that day, so no payment follows it and that month's interest is never charged. This
is the one place the statement differs from the engine's last entry, which still books a payment on
the payment day. Everywhere else the rows carry the engine's own interest and payments, entry by entry,
and every row satisfies previous balance + interest − payment − extra = balance.

**The Statement button** (`lib/scenarioStatement.ts`, the sheets in `pages/Scenarios.tsx`) is on every
loan and savings-pot card, in each scenario, Combined and the laptop view.

- **Loans:** one row per date money moves: a payment row (interest, payment, any extra dated that day)
  per schedule entry, and a row of its own for an extra on any other day. The header compares the
  finish date, payments left and interest with and without this card's actions. An uncalibrated loan
  has no schedule and so no rows; the sheet says so.
- **Savings pots:** `buildSavingsPotScheduleRows` over the card's own hypothetical
  (`SavingsPotImpact.whatIfPlan` through `potWhatIfActivity` / `potWhatIfTemplates`, the same helpers
  the card uses), from today to the latest of the last change + 12 months, the pot's target date and
  either reach date, capped at 30 years. The scenario's own lump sums and withdrawals are marked.
- **Credit cards have no button.** What-if's card maths is dateless (one "Today" section, a flat
  payoff count), so a dated statement would invent dates the engine never had.
- **Not `buildLoanLedgerRows`:** Borrowing's ledger rows have a non-monotonic `balanceAfter`.

Checks: `verify-scenario-finish-date.ts` and `verify-scenario-statement.ts`, against the real
2026-11-08 backup fixture (read by absolute path from the tracking folder, never committed), with the
clock pinned to that backup's day.

---

## 30. Charts and hit-testing

This app hand-rolls several charts (`components/TrendChart.tsx`).

> 🚨 **A responsive SVG with a fixed `viewBox` misleads a `getBoundingClientRect` hit-test.**
> `width="100%"` plus a fixed `viewBox` and no `preserveAspectRatio` means the default
> `xMidYMid meet`: the drawing is scaled **uniformly** and **centred**, so it does not fill the
> element. Measured, not assumed — in the 350px Trends modal the 320-wide pill chart had 15px of
> dead margin each side, and the 364-wide line chart rendered at 0.962. Any hit-test of the form
> `(clientX - rect.left) / rect.width * WIDTH` is then wrong near the edges.

**Map through the rendered transform instead:**
`(clientX - svg.getScreenCTM().e) / svg.getScreenCTM().a` (`clientToViewBoxX`). Correct at any
size, letterboxed or not. `preserveAspectRatio="none"` also works but distorts rounded pill caps.
**Any new chart must hit-test this way.** Touch tests need real CDP `Input.dispatchTouchEvent`, not
mouse events.

**The savings-pot pill chart**, specifically:

- **Fill = the period's end balance.** The full track height is the **highest balance reached
  anywhere in the view** (`SavingsPotTrendSeries.peakBalance`), counting a day's money in before
  its money out, because rows have no time of day. It is **not** net change — the first build did
  that, and the only tall column was a withdrawal.
- **Tooltip:** period label + end balance; red ↓ `£X OUT` / green ↑ `£X SAVED` / `No change` (net);
  a small `£in · £out` sub-label (gross); **fixed height**, no per-transaction list. Every point
  satisfies `moneyIn − moneyOut === netChange`, asserted in `verify-savings-pot-trend-series.ts`.
- **Periods before `openingDate` are not shown** in any granularity.
- Pills are capped at 24 viewBox units and centred in their slot; the slot is the touch target.

---

## 31. Progress bars, rings and RAG

`lib/progressSection.ts` holds the **pure** half: what the section is called, whether it renders at
all, and the numbers its bars and rings are drawn from. It lives in `lib` so a verify script can
assert it against the real backups, and so the **bar** and the **ring** are mathematically
incapable of disagreeing — both go through `summarizeLoansProgress`.

### A loan's ring and its legend carry different numbers, on purpose

Three solid round-capped arcs — green paid, amber projected, red remaining — plus a legend table.
On a £10,000 loan with £4,000 paid and £500/month over the next three cycles:

| | segments (the ring) | legend (the table) |
|---|---|---|
| Paid | 40% | 40%, £4,000 |
| Projected | **15%** | **55%**, £5,500 |
| Remaining | 45% | 45%, £4,500 |
| **Sums to** | **100** | **140** |

The amber **arc** is the £1,500 *increment*, because it is drawn starting where green stops.
The amber **row** is the £5,500 *cumulative* figure, because the table exists to explain the
balances printed beside it. **The `%` column summing to 140 is correct**, and the single most
likely "fix" a later session will attempt is to make them agree. Likewise the delta column: **only
the amber row carries one**; green and red both read an em dash. `verify-rag-legend-rows.ts` pins
it because `−£1,500` on the red row is the plausible mistake.

Red is derived as the **remainder** of the ring (`100 − paid − projected`), which guarantees the
arcs sum to exactly 100 at every rounding.

**Scope is enforced by construction.** RAG is loans only. `ProgressRing` switches on whether a
`segments` prop was passed at all, and `verify-progress-section.ts` asserts at the **source** that
exactly two of the four rings pass one — a numeric check cannot see a later session helpfully
extending RAG to every ring.

### Round caps overlap by a full stroke width

`strokeLinecap="round"` extends each end of an arc by **half** the stroke width beyond the path's
real endpoint, so two arcs butted together at the same angle overlap by a **whole** stroke width —
at the ring's 22px stroke, very visible, and it reads as a rendering bug. `ProgressRing` insets
every segment at both ends by `strokeWidth / 2 + SEGMENT_GAP / 2`; the cap then fills back out to
the nominal boundary and `SEGMENT_GAP` of background shows between neighbours. Chosen over
z-ordering, which only *hides* the overlap while leaving the boundary half a stroke width from the
number it represents.

> **The consequence to know about:** a segment's path can inset to nothing. An arc shorter than
> `2 × inset` would render with a **negative** dash length, which SVG draws as a **full circle** —
> a 0.3% segment would paint the entire ring in its colour. Those segments are dropped instead. A
> single segment owning the whole ring skips the mechanism and draws a plain circle.

### The progress bar's tooltip

`ProgressBar`'s mini-tooltip arrows must land exactly on the end of the fill. **Every x is a
percentage of the bar's width** (`progressTooltipLayout`) and the tooltip row is a sibling of the
bar inside one `w-full` parent — so "42%" resolves to the same x in both at any screen width, with
nothing measured and nothing to drift. The only pixel values are the box's height and the arrow's
own size. **If anyone "simplifies" this to a measured pixel offset, the arrows will be right at one
width and wrong at another.** Near 0%/100% the *box* is clamped inside the bar's bounds; the arrows
never are.

Related: a CSS border-triangle **cannot carry a border**. Outlining one with a second, larger
triangle leaves its flat top edge showing as a sliver. The arrow is an SVG `<polyline>` tracing
left corner → tip → right corner precisely so the top edge is never drawn.

### A modal's horizon and the page's are allowed to disagree

`ProgressModal` covers the page, so the page's This cycle / Next 3 cycles control sits behind it and
cannot be reached. The loan modals therefore carry **their own** control, deliberately independent
of the page's. The preview bar outside keeps following the page.

> 🚨 **This is why `horizonEndDate` became `horizonEndFor(horizon)`.** The old fixed date was
> derived by each caller from the *page's* horizon. With the page on This cycle and the modal on
> Next 3 cycles, the projection would have been taken against this cycle's end and every amber
> segment would have been far too small, with nothing on screen to suggest anything was wrong.

---

## 32. Categories and icons

A `Category` is a first-class entity carrying the icon and colour; every item in it inherits the
look. Four reserved built-in ids are seeded at init and undeletable:
`CREDIT_CARD_CATEGORY_ID`, `INCOME_CATEGORY_ID`, `BILLS_CATEGORY_ID`, `SAVINGS_CATEGORY_ID`.

**Icon selection is three layers:**

1. `lib/billIcons.ts` — the 35 permanent, always-visible icons. **These never change**, so existing
   categories never shift meaning.
2. `lib/extendedIcons.ts` — the "invisible" library, used **only** to suggest an icon for a
   brand-new category. Each entry is offered at most once: an icon in use by any category is
   excluded, computed live from the category list rather than a persisted flag, so deleting a
   category quietly frees its icon again. **Every name here was checked against the installed
   `lucide-react` exports before being added** — some very plausible-sounding icon names do not
   exist and will break the build.
3. `lib/iconSuggestions.ts` — the pure matcher. `lib/datamuse.ts` is an optional, best-effort
   network fallback supplying *extra keywords* when the local match is weak. It is **the only
   network call in the app**, needs no key, and any failure — no connection, timeout, non-2xx,
   malformed JSON — silently resolves to an empty list, so category creation always works offline.

---

## 33. Delete semantics

`lib/deleteReassign.ts`. Deleting a **Person**, a **Pot** or a **Savings Pot** is **RESTRICT**:
blocked while anything still points at it.

- `findDeleteBlockers` lists what is blocking.
- **Decisions are staged.** The sheet stages Move or Delete per item and nothing changes until
  Delete, which applies all of them plus the delete in one update, or nothing.
- **Moves from a delete rewrite PENDING rows only** (a row cleared today included). The
  Bills/Borrowing "move to a pot" flow keeps its own cleared-rows-too behaviour, because it is
  answering a different question (§13).
- **Joint splits (PROMPT-16 D3, 2026-09-23):** a joint item blocks a person's delete **only when
  they are its payee**. A non-payee's share simply falls to whoever remains (`costForPerson` splits
  the remainder among every non-payee), so it is not listed and nothing is written; taking a payee's
  item over **keeps its split**. 100% is right only when a single person is left, where the item
  becomes Personal. 🚨 The old rule listed every joint item with a split when a temporary third
  person was deleted, and each "move" set the share to 100 — nine real bills, doubled, in one
  evening, with `owner_id` untouched.

**Deliberately not restricted:**

- **Cleared transactions** are historical fact. They keep their ids and references exactly as they
  are and never block anything.
- **Pending rows generated by something** follow their generator: reassigning it rewrites them,
  deleting it sweeps them (`pendingSweep.ts`) — together with its cleared rows from the edit window
  (§10). Only hand-logged pending rows are listed individually.
- **`locationHistory` entries** are an audit trail, not live references.

---

## 34. Testing: the verify suite

**The house testing idiom** is `scripts/verify*.ts` — **166** plain `tsx` executables printing ✓/✗
(2026-09-23), each with a header explaining the real bug it prevents. Several read the fixtures in
`scripts/fixtures/`. **Write one alongside any change to `src/lib/`.**

> **The fixtures, and what each is for (PROMPT-12 Part 4):** four real backups (Adam 2026-09-15, mum
> 2026-09-15, 2026-09-17 and **2026-09-20** — the last is the only real file with a credit-card lump
> payment, and the first with `auto:` ids), plus **`finance-ledger-backup-2026-09-22-PROD.json`**,
> the real pre-detour production export `verify-delete-reassign.ts` reproduces PROMPT-16 D3 against
> (§33) — **five** real backups in all, read by absolute path from the tracking folder; the two
> committed fixtures in `scripts/fixtures/`; and **`scripts/lib/syntheticFixture.ts`**, the ONE
> synthetic dataset for every shape no real backup carries — a pension occurrence override, a
> savings-pot interest override and legacy recurring-deposit override, a salary sort with derived ids,
> a moved auto-cleared occurrence, and the seven round-up columns. `verify-mapping-nulls.ts` and
> `verify-import-regenerates-ids.ts` both read it and both assert the counts it exercised, so the
> coverage can never silently go vacuous again (MIGRATION-LESSONS §53, §63, §67). Add the next
> under-exercised shape there, not in a second fixture.

> 🚨 **Some verify scripts read real backups from OUTSIDE this repo, by absolute path** — see the
> warning in §44. They are not in git and there is no second copy.

```bash
npx tsc -b                 # must be clean
npx vitest run             # 45 tests: SavingsPotForm, LedgerProvider, OverdraftField, BillOwner
npm run check:divergence   # must pass: no un-registered difference from personal-ledger
for f in scripts/verify*.ts; do out=$(npx tsx "$f" 2>&1); rc=$?; \
  if [ $rc -ne 0 ] || echo "$out" | grep -qE "✗|^FAIL|Error:"; then \
  echo "FAIL: $f"; echo "$out" | grep -E "✗|^FAIL|Error:" | head -5; fi; done; echo DONE
```

🚨 **The glob has NO hyphen.** `scripts/verify-*.ts` does not match `scripts/verify.ts`, which
holds 48 of the checks above, so a hyphenated sweep silently skips them. **After adding a verify
file, run `ls scripts/verify*.ts | wc -l` and check the sweep's own count matches.**

**The sweep is strict on purpose:** a non-zero exit, a `✗`, a line starting `FAIL`, or an `Error:`
all fail. The old `✗`-only grep once let eight crashing or `FAIL:`-printing scripts count as
passes.

Things worth knowing about the suite itself:

- **Run the FULL sweep after any shared-engine change.** Two of one batch's three regressions were
  sitting undetected in files that session had not touched.
- **A verify script can assert the OLD behaviour.** Two scripts had sanity checks baked in that
  asserted behaviour a later decision reversed; both needed updating *with* the change, not
  "fixing".
- **Scripts reading real backups read them as of their export date.** An earlier "as of" makes
  already-cleared payments look future and fails for non-bug reasons.
- **Retesting the same entity across rounds gives false failures**, because cleared is immutable.
  Always build a fresh card or bill for a retest.
- Several scripts assert **from the source text**, not just numerically — because some failures (a
  restriction quietly extended to every ring, a toggle with no reachable home) are invisible to a
  numeric check.

---

## 35. Known limitations and open items

**Structural**

- Single device, no sync, no cloud backup. The JSON download is the only backup.
- Two-person households only for joint splitting.
- England & Wales bank holidays only; Scottish tax bands are not modelled.
- Tax constants are 2026/27 only; there is no year picker.
- Auto-clear is not byte-deterministic (fresh ids on newly due rows).

**Open items** — flagged, never fixed, each needing a decision:

| Item | Where | Note |
|---|---|---|
| Savings pot Year tooltip labels a cycle by its START month | `savingsPotLedger.ts` `buildSavingsPotTrendSeries` | A 28 Aug → 29 Sep cycle reads "Aug 2026" |
| Interest explanation reads "paid in quarterly" / "paid in annually" | `Salary.tsx` `InterestExplanationModal` | Pre-existing wording |
| Pot checklist lists the pot's own recurring-deposit template | `Salary.tsx` `potEligibleItems` | Partly fixed (`kind !== 'transfer'` added) |
| Pot row's stale "+£100 since" net-activity figure | Home / Wallet | Never investigated |
| Transactions duplicated by the pre-fix relocate bug | user data | Not retroactively cleaned; would need a one-off data pass |
| Statement bill as its own ledger row with one-tap clear | credit cards | A feature idea, partly delivered by the "Balance due" row |
| Combined multi-card cycle-grouped ledger | Home | Different cards have different payment days |
| `buildLoanLedgerRows`' non-monotonic `balanceAfter` | `ledgerLoans.ts`, Borrowing's loan ledger modal | §26 |
| Household header "projected" sums each person's OWN horizon | `householdLedger.ts` | Every Household list uses the **primary** person's cycles, so a four-weekly person's later horizon can hold a row that counts in the header but appears in no cycle |

**Things a previous session was surprised by — don't re-learn these**

- **A bug report's literal framing is often wrong.** "Buttons show in the collapsed card" turned
  out to be an ordering issue *within* the expanded block. Investigate before accepting the
  framing.
- **A "same fix" applied to a similar component often isn't.** `kind === 'transaction'` looked like
  the mirror of `kind !== 'transfer'` and broke the feature completely.
- **Empirical repro beats first-principles reading** for the credit-card engine: one root cause was
  found by running the real functions against synthetic data, after a code read suggested the
  reported behaviour was impossible.
- **When a fix changes one field on a materialised row, check every other field computed from it.**
  The occurrence date fix was tested against dates and balances, and nobody asked what *else* on
  the row was derived from the date. It was the cleared flag.

---
---

# The sync layer

Everything from here on exists **only in this repo**. `src/lib/powersync/**`,
`src/lib/store/powerSyncLedgerStore.ts`, `src/lib/supabaseClient.ts`, `src/context/AuthContext.tsx`
and five components are the whole of it, and every one of them is a listed row in
`DIVERGENCE.md`. Each file opens with a `SYNC APP ONLY` banner.

---

## 36. Why the sync layer is shaped like this

Supabase holds the data (Postgres + RLS + Auth + Storage); PowerSync holds a local SQLite database
on the device, keeps it in step, and queues writes for upload. The app is offline-first: every read
in the app is a read of the **local** database, never the network.

Four apps share one Supabase project, one `powersync_role`, one `powersync` publication and one
PowerSync instance, each in its own schema. Everything this app adds is additive.

**The design constraints that follow from that, and produce most of the rules below:**

1. **The origin is shared.** `personal-f`, both live ledger apps and the test app all live on
   `adamnc02.github.io`, so they share browser storage. Local table names and the local database
   file must be per-app or two apps read each other's rows.
2. **PowerSync resolves conflicts per column.** Two people editing two different fields of one bill
   must both survive, so every UPDATE must be narrow.
3. **A permanently rejected write blocks the upload queue forever.** The connector must discard
   them — and therefore must make that discard loud, or a wrong row disappears silently.
4. **`LedgerContext.tsx` must stay byte-identical** with `personal-ledger`. Everything the sync
   layer needs has to fit behind `LedgerStore`.

```
 React pages ──► LedgerContext ──► LedgerStore
                                      │
                       powerSyncLedgerStore  (first-sync gate, shadow diff,
                          │        ▲          echo suppression, per-device
                          │        │          primaryPersonId)
                   writes.ts    mapping.ts   (AppDataV2 ⇄ rows)
                          │        ▲
                   powerSyncAdapter  (one read txn / one write txn)
                          │
                   @powersync/web  (local SQLite over OPFS)
                          │  connector.ts (JWT + upload queue)
                          ▼
                   Supabase / Postgres  (RLS, schema shared_finance_ledger)
```

---

## 37. The table registry and the Sync Streams

`src/lib/powersync/tables.ts` is **the one list**. `schema.ts` builds the local PowerSync schema
from it, `connector.ts` maps local names back to Postgres ones, and
`scripts/print-sync-streams.ts` prints the Sync Streams YAML from it — so the three can never drift
apart.

27 tables, declared in **FK order, parents first**. Inserts run in that order, deletes in reverse.
Each entry declares its Postgres name, its columns and their kinds, whether it is scoped by
`household_id` (every table but `scenarios`, which is per user), and whether the **app** writes it
(`households` and `household_members` are read-only — functions write them).

> 🚨 **Local names are prefixed `sfl_` on purpose.** `personal-f`'s stream is auto-subscribed and
> outputs `people`, `households`, `household_members`, `loans`, `salary_deductions` and
> `scenarios`. A user of both apps would otherwise get two apps' rows in one local table. Each Sync
> Streams query renames its source with `AS sfl_<table>` — documented PowerSync behaviour: the
> alias maps the table to the new client-side name.

**Deliberately not declared locally:**

- **`id`** — PowerSync adds it.
- **`user_id`** on app tables — it defaults to `auth.uid()` server-side, and a declared column
  would send `user_id: null` over it on upsert.

**Column kinds:** numeric → `real`, so the app gets numbers; boolean → 0/1; `date`, `uuid` and
`jsonb` → `text`. Every array-backed table also carries a `position` (§38).

**The stream** is `shared_ledger_household`, `auto_subscribe: false`, one query per table:
household-scoped tables filter on `household_id IN (SELECT household_id FROM household_members
WHERE user_id = auth.user_id())`; `scenarios` filters on `user_id` directly.

> 🚨 The app connects with `includeDefaultStreams: false` and subscribes to that one stream
> explicitly. `personal-f`'s stream is auto-subscribed and must not download here.

---

## 38. The mapping boundary

`src/lib/powersync/mapping.ts` converts `AppDataV2` ⇄ rows, both directions. It is **pure** — no
PowerSync or Supabase import — so `verify-mapping-nulls.ts` runs it in Node against the real
backups.

**Every rule here fails silently if broken**, because the connector discards constraint-violating
writes. That is why each one has a check.

- **`'' ↔ NULL` on every id-shaped column.** Real data uses `''` for "no owner / no payee";
  Postgres rejects `''` in an FK column. Up: `'' → NULL`. Down: `NULL → ''` where the app type
  requires a string (`ownerId`, `payee` on templates and loans), otherwise the key is omitted.
- **Category ids carry `@<household_id>`.** Appended to `categories.id` and every `category_id`
  going up, stripped coming down. The 35 built-in ids are fixed, so without this two households
  would collide on every one of them. **The app never sees the suffix** — except Listly, which
  stores it verbatim.
- **Derived ids for app items that have none**, so two devices converge on one row (the connector
  upserts on id): pay cycle = the person's id; joint account = the household id; an override =
  `<parent>:<date>`; a calibration line = `<loan>:<date>:<n>`; a deduction =
  `<snapshot>:<deduction>`; a Salary Sort = `sort:<personId>:<payDate>` (§16).
- **Empty optional child lists come back absent**, not as `[]`.
- **`jsonb` is canonical text locally and a JSON *value* on upload.** Send the TEXT SQLite holds
  and Postgres stores a *string*, which syncs back as one.
- 🚨 **…and coming DOWN it has two shapes, because `fromRows` has two readers.** SQLite has no
  json type, so PowerSync returns jsonb as **TEXT**; **PostgREST returns it already PARSED**. The
  app reads the local database; the `ledger-alerts` Edge Function reads the server (§45). `j()`
  handles both, plus a third state — a double-encoded value, a JSON string holding JSON, which is
  what the connector wrote before `toServerRecord` (UAT 2026-09-19) — and `Value` admits an object
  for that reason. **Never narrow it back to `JSON.parse(String(v))`**: that is
  `JSON.parse("[object Object]")` on a parsed one, and it killed the live 20:00 run on 2026-09-22.
  `verify-alert-engine-bundle.ts` §5 builds the PostgREST shape explicitly and carries the
  control.
- **Pot `recurringDeposit*` is not synced** (superseded).
- **A recurring card expense's round-up choice is four columns**: `round_up_skipped`,
  `round_up_skipped_effective_from` and `round_up_skipped_history` (jsonb) on `recurring_templates`,
  and `round_up_skipped` on `recurring_template_occurrence_overrides` only — the pension and
  savings-pot override tables share the `OVERRIDE` column set and have no such column, so it is
  added per row in `toRows` rather than in `overrideRows`. A single payment's `false` is a real
  choice (round this one under a standing off) and survives as `false`.
  `verify-round-up-recurring-sync.ts`.
  🚨 **The migration adding them must be live before any build carrying them uploads from a device.**
  An upload naming a column the database does not have is not a fatal response code, so the
  connector retries it forever and that device's whole upload queue stops (MIGRATION-LESSONS §34).
- **Order.** Every array-backed table has a `position`. An append gets `last + 1`; a mid-list
  insert takes the midpoint of its neighbours; **a delete never renumbers**; reads sort by
  `(position, id)`. That is what preserves §12's index-based tie-breaks across a database that has
  no row order.

---

## 39. Narrow writes and the connector

`src/lib/powersync/writes.ts` turns "the app's data changed from A to B" into the smallest set of
row writes and applies them to the local database, which queues them for upload.

> 🚨 **HARD RULE — NARROW UPDATEs ONLY.** Every UPDATE sets only the columns whose value genuinely
> changed. PowerSync resolves conflicts per column (the connector PATCHes only what the local
> UPDATE set), and the whole table split rests on that. **A "write the whole row" shortcut would
> silently destroy that on every table at once.** `verify-powersync-store-diff.ts` proves a
> one-field edit writes one column.

**Order within one save** (FKs are `NO ACTION`):

1. **inserts**, parent tables first in `TABLE_ORDER` — and within `savings_pots`, a pot before any
   pot whose interest goes to it;
2. **updates**, so a reference is re-pointed before its old target goes;
3. **deletes**, child-first.

`src/lib/powersync/connector.ts` is PowerSync ⇄ Supabase:

- `fetchCredentials()` — the PowerSync URL plus the Supabase session's JWT.
- `uploadData()` — drains the local write queue one transaction at a time.
- **A PUT (local INSERT) drops null columns before the upsert.** A PUT only ever creates a row, so
  a null adds nothing on insert; but if the row already exists — two devices inserting one derived
  id — it would blank a column the other device set.
- **`jsonb` columns are sent as JSON values**, per §38.
- **A discarded write is logged loudly and kept** in `ledger:sync:rejected-writes`, never silently
  dropped. The discard itself stays: a write Postgres permanently rejects would otherwise block
  every later write behind it forever.

> 🚨 **No upload without a session** (`uploadAuth.ts`, MIGRATION-LESSONS §77). supabase-js sends the
> **publishable key** as the bearer whenever `getSession()` has no session — an access token that
> expired with no signal, then a refresh that failed. PostgREST runs that request as `anon`, which
> has no grant on any table in this schema, so every queued write came back `42501 permission
> denied for table` and was discarded; the device kept showing it until the next sync replaced the
> local copy. So `uploadData()` reads the session **before its first request** and throws without
> one (PowerSync keeps the transaction; sign-out never clears the local database, so it uploads on
> the next sign-in), and sets that JWT on **every** request. `isPermanentRejection()` splits 42501:
> an **RLS** refusal (`new row violates row-level security policy`) is discarded, a **privilege**
> refusal (`permission denied for …`) is retried. No signal at all is a network error and was always
> retried. `verify-upload-auth.ts` proves all three, with the old code-only rule as the control.

`src/lib/powersync/database.ts` is the database singleton. It uses **`OPFSCoopSyncVFS`**, not the
default VFS, which PowerSync's own docs flag as unreliable for multi-tab Safari/iOS — and this is a
PWA.

> 🚨 **`dbFilename` MUST differ per app.** OPFS is per **origin**. This app's name comes from the
> build (`VITE_POWERSYNC_DB_FILENAME`): `shared-finance-ledger.db` live,
> `finance-ledger-test-sync.db` in the test app's `/sync/` build, and `personal-finance.db` belongs
> to `personal-f`. **No default**, so a build that forgot it fails loudly rather than sharing a
> file.

`src/lib/powersync/powerSyncAdapter.ts` is the real `SyncDatabase` behind the store: every table
read in **one** read transaction (a consistent snapshot, never half a sync), writes in one write
transaction, and a change callback over this app's tables only.

---

## 40. `powerSyncLedgerStore`

`src/lib/store/powerSyncLedgerStore.ts` implements `LedgerStore` (§4) without changing it.

### The first-sync gate

> 🚨 **Nothing is written until PowerSync reports this app's stream has synced.** `save()` is a
> logged no-op before then, and `load()` does not resolve. Three things write without the user
> touching anything — `defaultLedgerData()`'s seed, `migrateLedgerData()`'s re-added built-ins, and
> `autoClearDuePayments` — and ungated, a device that had not synced would duplicate categories
> across the household and push transactions against an empty ledger.
> `verify-first-sync-gate.ts` proves it.

`SyncRoot` shows "Syncing your household…" until then; the store's own gate is the second lock.

`migrateLedgerData()`'s backfills are **re-derived on every read and never written**. A re-derived
row is only inserted if the user edits it.

### The shadow diff

`save(next)` diffs the store's own **shadow of the database**, not the provider's `prev`. Data the
store delivered through `subscribe` is recognised **by reference** and never written back (echo
suppression).

### Deliveries

Every local or synced change triggers one consistent read of all 27 tables in one read
transaction. **A read that overlapped a save is dropped** — the save's own change triggers the next
read. **The first delivery is `wholesale`**, which bumps `importGeneration` (§5).

### `primaryPersonId` is per device and never syncs

Resolved on every read, in order:

1. a choice made on **this device** (`localStorage['ledger:sync:primary-person:<dbFile>:<userId>']`);
2. otherwise the person whose `linked_user_id` is me;
3. otherwise the first person.

It is **re-preferred on every read**, not only on the first.

🚨 **The view is not evidence of the link** (PROMPT-16). A device with a stored choice shows the
right person for ever whether or not `linked_user_id` was ever written, and low-balance alerts are
addressed from the link alone. So the store also remembers **who this device last showed**, by
choice or by link (`…:shown`, id + name — never the `people[0]` fallback), and on boot `SyncRoot`
runs `identityAction`: linked → ready; my chosen row unlinked → link it (self-heal, fills an empty
column only); the person I was showing is gone or now someone else's → link the one unlinked person
with the same name, else **ask**; just joined or a dead choice → ask; otherwise ready.

### A second device never re-creates what a restore deleted (PROMPT-16 Part G)

A wholesale restore reaches the other device as several server commits: new rows first (parents
before transactions, `TABLE_ORDER`), then the old transactions' deletes, then the old templates,
people and pay cycles. In those windows the app's auto-clearing pass, which runs on every data
change, materialises occurrences that either the server has just deleted or the file is about to
deliver — orphans pointing at the previous generation, and slots filled twice. The store therefore
tracks, for the session, every row id and occurrence slot (`dedupeKey`) that arrived **deleted**
from the server and every parent row that **only just arrived**, and drops any derived transaction
insert that would refill or point at one; the parent counts as settled from the next read. This
device's own deletes and inserts are excluded, and an explicit `setData` (a restore or patch the
user asked for) may still bring a row back. `SyncRoot` also passes `deliveryDebounceMs: 400` so a
burst of commits is read as one state. `verify-stale-writes-during-restore.ts`, with both controls.

### The store decides what an import is

`LedgerContext.setData` is shared code and says nothing about imports. So: **a save is an import
when *none* of its twelve lists is one the store has delivered, loaded or saved before.** Every
real edit keeps at least the lists it did not touch.

> Comparing against the provider's `prev` is **not** enough: when a sync delivery and an edit land
> in one render, `prev` is older than the edit's base and every list looks new — which would re-id
> the whole household.

### The household can change under an open device

Every read checks the synced `household_members`. Once the user has been seen in the session's
household, **losing it suspends the store** — no writes, no deliveries, `onHouseholdLost` — and
`SyncRoot` clears the local copy and boots again. Without this, a stale device re-sent its whole
ledger into the old household (a live test produced 16 RLS rejections). The empty-household screen
also moves on by itself when another device fills the household.

---

## 41. Boot, auth and the rescue

`src/context/AuthContext.tsx` holds the Supabase Auth session. `src/components/AuthGate.tsx` is the
mandatory sign-in screen (Google, or email and password). `src/lib/supabaseClient.ts` is the one
client, scoped to `shared_finance_ledger` **once, here**, so every `.from()` and `.rpc()` targets
the right schema. The publishable key is public by design: **RLS protects the data, not the key.**

`src/components/SyncRoot.tsx` is everything between "the app opened" and "the ledger renders":

```
sign in → ensure_household() → connect (this app's stream only) → wait for first sync
        → empty household? Import / Start fresh / Join : the ledger
```

`ensure_household()` (`src/lib/powersync/household.ts`) creates the household on first call, seeded
server-side with the 35 categories, and is resolved once per user per session, cleared on sign-out
so a different account on the same device never reuses it. **It runs before the first sync counts**,
or the gate would open on a truly empty ledger.

**An empty household is never given a "Me" automatically** — that would be carried into the second
person's join path.

### A boot step that is merely slow must say so (PROMPT-16 Part E)

`src/lib/powersync/slowOperation.ts`. When a different account signs in on this device, `SyncRoot`
calls `disconnectAndClear()` before anything else. **OPFS locks are per ORIGIN, not per app**, and
every app here is on `adamnc02.github.io` — so Listly open in another tab blocks the clear, and
`OPFSCoopSyncVFS` **waits rather than failing**: no error, no timeout, nothing in the console, and
"Preparing this device…" on screen for ever (MIGRATION-LESSONS §64).

🚨 **The cost was the silence, not the wait.** The screen named the device, so the suspicion went to
auth, RLS, membership and the sync stream — four healthy things checked against the live database
before the real cause was found.

`warnIfSlow` changes the **line** after `SLOW_CLEAR_AFTER_MS` (10 s) to name the likely cause —
another tab or installed app on this origin holding the local database — and offers the same restart
the `error` phase does.

🚨 **It must never abort the clear.** A half-cleared database still belonging to the previous user is
far worse than a slow one. **Change the message, not the operation.**
`verify-slow-operation.ts` resolves the clear after a delay, asserts the line changed while it was
still pending and that the app still reaches `ready`; its control removes the timeout and shows the
line never changing.

### The rescue

`src/components/LegacyDataMigration.tsx` is the empty-household screen: *Import this device's data*
(only when there is some worth offering) / *Import a backup file* / *Start fresh* / *Join with a
code*. `src/lib/powersync/legacyData.ts` is the reader.

> 🚨 **`ledger:app-data-v2:v1` is read with `getItem` and nothing else, ever.** It is the same key,
> on the same origin, as the offline `personal-ledger` app — a real, unbacked-up ledger.
> `personal-f`'s version of this component removed its old key after importing **and** after "Start
> fresh"; ported as-is, that would delete the offline app's data on any device with both apps.
> "Offered" is recorded under `ledger:sync:legacy-offered:<userId>`.
> `verify-legacy-migration.ts` proves it from the source and from a Storage that records every
> call.

The read still runs `migrateLedgerData`, because a pre-feature backup has no pots, salary sorts or
joint account and must be backfilled before it is anything the app can load.

> **The switch and the rescue ship together.** The moment this app reads from PowerSync, anything
> under the old key is invisible. `scripts/check-sync-build.ts` proves the live bundle carries this
> app's database file, its own stream, `includeDefaultStreams`, the wired-in sync layer **and** the
> rescue, in the same release. `npm run deploy` runs it.

---

## 42. Households, link codes and "Set as me"

`src/lib/powersync/linking.ts` calls the household link-code functions in
`shared_finance_ledger` — `security definer`, the caller only.

**Redeem moves the joiner's OWN data server-side** (their "Set as me" person and everything
attached to it; joint items stay behind). **The local copy does not follow**: the caller clears
this device's database and boots again through the first-sync gate. The redeemer's *other* open
devices find out from synced membership and do the same (§40).

A same-named person left behind comes back as `duplicate_person_id` and is kept on this device
until it is dealt with. `src/components/DuplicatePersonBanner.tsx` resolves it **through the app's
own `DeleteGuardModal`** (§33): everything still pointing at the duplicate has to be moved or
deleted first, deliberately, and only then is the row removed. That is the tested path, and it
means **no second merge implementation**.

### "Set as me" = link + view

The button is an **explicit tap**: `LedgerContext.setPrimaryPerson` calls the optional
`LedgerStore.setPrimaryPerson(id)` *before* it changes `primaryPersonId` (shared code, identical in
the offline app, whose store ignores the call). The **store** links on that tap, and on nothing
else, as one-column UPDATEs:

| Case | What is written |
|---|---|
| A tap on an **unlinked** row, whether or not the view moved | Linked, with my previous row cleared **first** (unique index) |
| A tap on a row linked to **someone else** | View only, never taken — **unless I have no linked row at all**, which is how the second person claims their row if the first tapped it before they joined |
| Any save with **no tap** (a delete moving the view, a sync, an edit) | Nothing is written, whatever `primaryPersonId` did |
| An import, or Start fresh | Links its own new "Me" |

🚨 **Before PROMPT-16 the tap was inferred from `primaryPersonId` changing** (MIGRATION-LESSONS
§39, one field down). Tapping the person already in view wrote nothing — Adam's production row was
never linked and his alerts were silent — and any save that moved the view could claim a partner's
row. `verify-set-as-me.ts` pins all of it, with the controls.

🚨 **A link can only be written by the user it names.** `people_enforce_self_link` refuses (42501,
discarded by the connector) any `linked_user_id` that is not `auth.uid()`, so this device can link
me and nobody else, and there is no SQL repair for a missing link. Unlinking is allowed for anyone.

---

## 43. Imports, ids, patches and Backup & Restore

### Every import regenerates ids

`src/lib/powersync/importIds.ts`. Every synced table has one table-wide text primary key, so the
same backup imported into two households would give both the same row ids: the second household's
upload is refused and **the connector discards it, silently**.

An import therefore keeps **only** the 35 fixed category ids (already made unique per household by
the `@<household>` suffix) and gives everything else a new id.

> **Why a generic walk and not a list of fields:** the field nobody thought of fails silently.
> Every object in the data that has an `id` gets a new one, and then **every string value anywhere
> in the data** that equals one of the old ids is replaced by its new one — `ownerId`, `payee`,
> `personId`, `potId`, `savingsPotId`, `creditCardId`, `categoryId`, `sourceId`, `transactionId`,
> `followsIncomeSource.pensionId`, `interestDestination.*` and anything added later.
>
> 🚨 **The two composite id kinds are EXCLUDED from that walk and re-derived instead** (PROMPT-12
> Part 4, 2026-09-23): `auto:<sourceType>:<sourceId>:<slotDate>` (§10) and
> `sort:<personId>:<payDate>[:<destination>[:tx]]` (§42). Re-derivation means **swapping the ids
> inside the composite for their new ones and nothing else** — the slot date an auto id names is
> kept even when the row has since been moved (APP-KNOWLEDGE §1.5a: identity is the slot), and a sort
> keeps the shape two devices converge on. Before this, a `sort:` id was collected like any other,
> handed a nanoid by the walk, and the re-derivation (keyed on the prefix) never saw it; and an auto id
> was recomputed from `dedupeKey`, i.e. the row's *current* date. Neither was visible to any real
> backup: `scripts/lib/syntheticFixture.ts` is what found both.

### …unless the file is this household's own (PROMPT-14 Part 4)

`isSameHouseholdPatch` in `powerSyncLedgerStore.ts`. If **any** id in the incoming data is one the
store already holds, the file came from here and was edited: the ids are kept and `diffRows` does
its ordinary narrow work. One field edited is one `UPDATE` of one column — no id churn, no identity
reset, one narrow update on the other phone.

🚨 **Two id classes must never count as evidence**, and dropping either would call a genuinely
foreign backup a patch — the collision above, through the front door:

- the **35 fixed category ids**, which `regenerateIds` keeps on purpose so every household has them;
- **`auto:` and `sort:` ids**, which are derived from the ids inside them, so a match there is
  already being reported by the person or source id it contains.

A hand-trimmed file (rows deleted by hand) still reads as a patch and the diff deletes the missing
rows. That is correct — and it is why the confirm says how many rows will be **deleted**
(`rowsRemovedByPatch`), not only how many replaced.

### A restore must not reassign who everyone is (PROMPT-14 Part 5)

`linked_user_id` is a **server-only column `toRows` never writes**, so a full import deletes every
other member's link along with their row. `linkOps` re-links only the person doing the restore.
Their next read then walks choice → linked → `people[0]`: a dead choice, no linked row, and they
**silently become whoever sorts first, with that person's pay cycle**.

🚨 **PROMPT-14's fix — the restorer re-linking every member by name (`relinkOps`) — could never
work and is gone.** The server's `people_enforce_self_link` trigger refuses a link written by anyone
but the user it names, so the restorer's device emitted writes the server discarded (42501), and the
other member stayed unlinked through three live runs while the unit test passed against a fake with
no trigger (`FakeSyncDb.actingUser` now models it). Since PROMPT-16 **each member's own device
re-links itself**: it remembers who it last showed (§40) and on boot links the one unlinked incoming
person with the same name (trimmed, case-insensitive), or **asks** "which person are you?".
🚨 **Ambiguous or missing is never guessed:** a rename, or two people with the name, asks.
`verify-restore-preserves-identity.ts`, whose control is the run that lands on the wrong person.

### Backup & Restore

`src/lib/powersync/backup.ts`. One snapshot a day, automatically, to a private bucket at
`<user id>/<yyyy-mm-dd>.json` (the bucket's policies limit each user to their own folder). A second
backup the same day replaces it. **The newest 30 are kept** — `pruneSnapshots`, deliberately a
separate function from `removeAllSnapshots`, which is Delete my app data's and takes no filter.

Since PROMPT-14 there is **one** Backup & Restore, in the Account modal, each button opening one
follow-up step (cloud / this device, cloud / a file). Both restore routes converge on one
`restoreFrom(source)` so they cannot drift, and both are gated on the ledger being present — which
`SyncRoot` only provides after first sync, because restoring into a half-populated shadow would diff
against rows that have not arrived and **delete what it cannot see**.

A snapshot is **the same bytes as the Wallet page's download**: both write paths call
`serialiseLedgerBackup` and both read paths call `parseLedgerBackupJson`. That used to be true by
coincidence — two call sites that happened to agree — and `verify-backup-format-parity.ts` now holds
it as an invariant.

> **Restore replaces the WHOLE HOUSEHOLD on every device**, so it is always a deliberate action
> behind a warning that names the source and says what it replaces, and is **never offered at
> sign-in**.

### Hand-editing the data: which of the two routes (PROMPT-14 Part 6)

Both routes are legitimate and **they fail in opposite directions**, which is why the choice is
written down. The worked examples are in `APP-KNOWLEDGE.md` §1.30.

**Edit the row in the Supabase table editor** when the change is a *value*, in a column that is not
a reference and is not part of a composite id. It is surgical and replicates down the ordinary sync
path. Three traps, each learnt the hard way:

- **`jsonb` must be a JSON value, never a string** (§38) — `amount_history`, `interest_history`,
  `payday_history`, scenario actions;
- **composite ids encode their own data** (§10, §42): changing `salary_sorts.pay_date` orphans
  `sort:<personId>:<payDate>`, its targets and its transfer; the same goes for `auto:<dedupeKey>`.
  Change the id too, or do it in JSON;
- **`position` is real-valued**: append = last + 1, mid-list = the midpoint, **never renumber**.

**Export, edit the JSON, re-import** when the change is *structural* — deleting an entity and the
rows that point at it, re-parenting a pot, anything touching a `sort:` or `auto:` id. One edit in a
self-consistent document beats a hand-written cascade across 27 tables, and `migrateLedgerData` +
`reconcilePersonReferences` run on the way back in, which the table editor bypasses entirely. This
is the route `isSameHouseholdPatch` above exists to make cheap: **Back Up Now → This device**, edit
the JSON, **Restore → A file**, and only the fields that actually changed are written.

🚨 **Never hand-edit `households`, `household_members` or `linked_user_id`.** Those are what the RLS
policies and the link/redeem functions maintain, and only a member's own device may write their own
link (§42).

---

## 44. The divergence register, and the other apps on this project

### `DIVERGENCE.md`

`npm run check:divergence` reads the **Allowed divergence** table, diffs this repo's `src/` against
`personal-ledger/src/`, and **fails on any difference not covered by a listed path**. Keep the
table machine-readable: one path or glob per row, no prose in the path column.

> 🚨 **`DIVERGENCE.md` is NOT in this repo.** It lives at
> `~/Downloads/App Development & Bug Tracking/shared-finance-ledger/DIVERGENCE.md` and
> `scripts/check-divergence.ts` reads it there **by absolute path**.
>
> 🚨 **SIX files in that folder are load-bearing at runtime, not four** (re-counted 2026-09-23).
> `DIVERGENCE.md` plus **five** real backups, none of them in git and none with a second copy.
> Deleting any one of them breaks the sweep — silently, until the next run:
>
> | File in `App Development & Bug Tracking/shared-finance-ledger/` | Read by | `personal-ledger` | here | `finance-ledger-test` |
> |---|---|---|---|---|
> | `DIVERGENCE.md` | `check-divergence.ts`, and so `npm run deploy`'s guard | — | 1 | — |
> | `finance-ledger-backup-2026-09-15.json` | the sweep | 28 | 39 | 39 |
> | `finance-ledger-backup-2026-09-15-mum.json` | the sweep | 21 | 23 | 23 |
> | `finance-ledger-backup-2026-09-17-mum.json` | the sweep | 15 | 20 | 20 |
> | **`finance-ledger-backup-2026-09-20-mum.json`** | `verify-mapping-nulls.ts`, `verify-import-regenerates-ids.ts` (PROMPT-12 Part 4) | 0 | 2 | 2 |
> | **`finance-ledger-backup-2026-09-22-PROD.json`** | `verify-delete-reassign.ts` — the real pre-detour production export PROMPT-16 D3 was proven against | 1 | 1 | 1 |
>
> The last two became load-bearing **after** the 2026-09-21 cleanup earmark was written, which is
> exactly how a file like this gets tidied away. **Re-run the path sweep before deleting anything in
> that folder**, rather than trusting any list — including this one:
>
> ```bash
> cd ~/Documents/GitHub && grep -rhoE "App Development & Bug Tracking/[A-Za-z0-9 ._&'-]+(/[A-Za-z0-9 ._&'-]+)*" \
>   personal-ledger/scripts shared-finance-ledger/scripts finance-ledger-test/scripts listly/scripts \
>   | sort | uniq -c | sort -rn
> ```

**Explicitly not allowed to diverge** — a difference here is a bug, not a decision:

- `src/lib/**`, except `src/lib/powersync/**`, `src/lib/supabaseClient.ts` and
  `src/lib/store/powerSyncLedgerStore.ts`
- `src/pages/**`
- `src/components/**`, except the five sync components and `syncControls.ts`
- `src/types/models.ts`
- **`src/context/LedgerContext.tsx`** — the whole point of the store interface. If this file ever
  needs to differ, **stop and reconsider the interface.**

> Two bullets in that file (`src/lib/**` and `src/components/**`) must each stay on **one line**:
> `check-divergence.ts` reads each bullet's first path as the rule and every path after "except" as
> a carve-out, per line.

Out of scope for the register: `finance-ledger-test` (which has its own, `TEST-APP-DIVERGENCE.md`)
and divergences that are only *planned* (those live in `BUILD-PLAN.md`).

### Sync-only verify scripts

| Script | Proves |
|---|---|
| `verify-first-sync-gate.ts` | Nothing written before first sync; wholesale first delivery; per-device `primaryPersonId` |
| `verify-powersync-store-diff.ts` | Narrow writes, echo suppression, positions, FK order, import |
| `verify-mapping-nulls.ts` | Every real backup round-trips; no `''` in an FK column; every written column exists; `jsonb` never sent as a string |
| `verify-legacy-migration.ts` | The rescue runs only on an empty household, is offered once per account, and **never writes or removes `ledger:app-data-v2:v1`** |
| `verify-import-regenerates-ids.ts` | One backup in two households shares no row id; every reference remapped; restoring twice leaves no duplicate |
| `verify-set-as-me.ts` | `linked_user_id` written narrowly on an explicit tap only, previous row cleared first, a partner's row never taken by an ordinary save; `identityAction` heals an unlinked chosen row and never the fallback |
| `verify-restore-preserves-identity.ts` | After a restore the other member's device re-links itself by remembered name or asks; the restorer emits no op the server would refuse (trigger modelled) |
| `verify-stale-writes-during-restore.ts` | A second device online during a restore re-creates nothing the server deleted and materialises nothing for parents that only just arrived (both controls) |
| `verify-slow-operation.ts` | The boot line names a blocking tab after 10 s without aborting the clear |
| `verify-salary-sort-sync.ts` | Two devices sorting one payday converge on one sort and one transfer; two people paid the same day get a sort each |

`scripts/lib/fakeSyncDb.ts` is the in-memory stand-in for PowerSync's local database those checks
run against. It is deliberately **not** named `verify-*`, so the in-repo sweep does not pick it up.
`check-divergence.ts` is deliberately not named `verify-*` either, so the sweep does not require
the sibling repo to exist.

### The other apps

| App | Schema | Note |
|---|---|---|
| `personal-f` | `personal_finance` | Its stream **auto-subscribes**, which is why local table names here are prefixed and `includeDefaultStreams` is false |
| `my_dream_clean` | `my_dream_clean` | No relational tables — Supabase Auth plus JSON snapshots in Storage |
| **this app** | `shared_finance_ledger` | 27 tables |
| `listly` | `listly` | **Writes into this schema** — see below |

> 🚨 **`shared_finance_ledger.transactions` has a second writer.** Listly turns a priced shop into
> a transaction via a `security definer` trigger on its own `listly.shop_completions` table. Those
> rows are `type: 'expense'`, `direction: 'out'`, `payment_method: 'card'`, `note` = the shopping
> list's name, with the household's own `category_id` and the `owner_id`/`pot_id` of whichever
> account was picked (null owner for a joint shop). **`source_type` and `source_id` are null**, so
> they cannot be told apart from a hand-entered ad-hoc expense — which is deliberate: they are
> ordinary spend and should behave like it.
>
> They need no special handling. But **any assumption that this app created every row in
> `transactions` is now wrong**, including anything inferring provenance from `source_id`,
> `user_id` or the absence of them.
>
> Listly also depends on this schema's household model. **Before changing `my_household_ids()`,
> `households`, `household_members`, `ensure_household()`, the link-code functions,
> `erase_my_data()`, or the shapes of `people` / `categories` / `pots` / `savings_pots` /
> `joint_account`, read `listly/docs/LEDGER-INTEGRATION.md`. Every failure there is silent.**

---

## 45. Low-balance alerts (PROMPT-14 Part 7)

At **20:00 Europe/London** every evening, one push notification per watched account whose projected
running balance dips below zero **in the next 7 days** — repeating each evening until it clears.

### The rule

`src/lib/shortfall.ts`, **shared with `personal-ledger`** because it is pure arithmetic over the
existing engines and invents no maths of its own.

🚨 **It is the DIP, not a balance at the far end.** `cycleBalanceSeries` walks forward day by day
and `findShortfalls` reports the **first** day the projected balance goes below zero. So it fires on
an account that is perfectly healthy a fortnight later — which is the entire point, because money
that is £200 short on the 12th still bounces a direct debit on the 12th. The one-line-shorter
compare-the-end-balance version is `verify-shortfall.ts`'s control, and it must keep missing a case
the real rule catches.

### 🚨 TWO HORIZONS, AND THEY ARE NOT THE SAME NUMBER (2026-09-23)

Adam, on a real alert: *"these notifications aren't tied to a cycle, they're simply a day-by-day
walkthrough … 7 day walk ahead, but don't use the same limit for checking next incoming money, this
is unbounded … next incoming is quite literally the next incoming cash."*

| | Horizon | Why |
|---|---|---|
| The **dip** search | `SHORTFALL_WALK_DAYS` = **7 days**, from tomorrow | A heads-up about something 8 days out is not actionable the way one about Tuesday is — and the alert is nightly, so tomorrow's walk sees it anyway |
| `nextMoneyIn`, `moneyInBefore`, `recoversOn` | **Unbounded** — as far as the ledger generates (three cycles) | *"When does this get better?"* has a true answer whatever the date. Truncating it produces a confident lie |

**Collapsing them back into one window is a SILENT regression**: the alert still sends, it just
stops telling the truth about relief. `verify-shortfall-walk-window.ts` §1 and §2 are the controls.

### What this replaced, and the three defects it fixed

Until 2026-09-23 the search ran to **the end of the primary person's current pay cycle**. Every part
of that was wrong for a shared household, and on 2026-09-23 all three failed at once in one real
notification:

> *"Disney+ (£14.99) on 28 September leaves you £13.57 short. Nothing more due in before 7 October."*

1. **The joint account has no pay cycle**, so it borrowed the primary person's — and the server has
   no `primaryPersonId`, because it is per-device and never syncs (DECISIONS Q3).
   `shortfallsForHousehold` guessed *"the first `people` row with a `linked_user_id"*, off an
   unordered `select('*')` in the Edge Function. **Which person's cycle every joint alert was
   measured against was effectively random, and could flip between nights.**
2. **The cycle end leaked into the prose as a date.** "7 October" was the end of Ella's four-weekly
   cycle. Nothing was due in on it; there was an outgoing bill. Adam read it as a payment date,
   which is exactly what it looks like. 🚨 **That line now carries NO date at all** — by definition
   nothing happens on it, because that branch is the one where the unbounded search found nothing.
3. **The cycle end truncated the search for incoming money.** Adam's £800 monthly deposit into the
   joint account was resolved against *Ella's* payday rather than its **owner's** (see below), which
   moved it to 8 October — one day past that horizon. It did not go missing, which would have been
   obvious. It **moved**, and the alert reported "nothing more due in".

🚨 **`cyclePersonId` still exists, and is now ONLY a generation horizon** — how far ahead to build
the ledger so the unbounded lookahead has something to find. **No date is ever compared against it.**
Reintroducing it as a boundary brings back all three defects at once.

### 🚨 A `followsPayday` transfer follows its OWNER's payday (2026-09-23)

`payCycleForTemplate` in `schedule.ts`, used by `computeJointAccountProjection`, by `autoClear`'s
non-personal transfer step, and (since 2026-09-25, when they were found still using the primary's)
inside the pot generators. See §20. A `kind: 'transfer'` template never carries `location: 'joint'`, so both
callers used to reach for the only pay cycle to hand — the primary person's — and resolved **every**
household member's payday-following transfer against that one person's payday.

**This is invisible in a one-person household**, which is why it survived. In a two-person one it
silently *moves* money: Adam's £800, owner Adam, payday the 28th, generated on **8 October** when
measured against Ella's four-weekly cycle. The `autoClear` call site is the worse of the two, because
it materialises a **cleared** Transaction at that wrong date.

A template with no owner (a joint-location bill has `ownerId: ''`) still falls back to the primary,
where there is genuinely no better answer — and `kind: 'bill'` ignores `followsPayday` anyway, so
nothing there changed. `verify-shortfall-walk-window.ts` §3 pins all of it against the real export,
with the old behaviour as its control.

🚨 **THE SEARCH STARTS TOMORROW — the walk does not.** Adam, 2026-09-22: *"ignore today, look from
tomorrow and report the first dip."* An alert sent at 20:00 is a heads-up about what is coming;
today has happened and there is nothing left to do about it.

The distinction is the whole trick, and getting it wrong is silent:

- The series is built from the **current cycle's start to the generation horizon** — wider than the
  dip window at BOTH ends — so tomorrow's day-end carries the opening balance and every payment
  already gone out, and the lookahead has somewhere to look.
- Only the **search** is narrowed — `series.filter((p) => p.date > todayIso && p.date <= windowEnd)`.
- **Rebuilding the series from tomorrow instead would drop all of that history** and report an
  account as healthy because its past vanished. `verify-shortfall.ts` pins the figure as well as
  the date for exactly this reason, and carries a control proving the whole series still dips on
  the earlier day.

Two consequences, both deliberate:

- **A dip that has already recovered is no longer an alert.** It used to fire every evening about a
  day that was over and fixed.
- **There is no past tense any more.** `isPast` and *"You've been £212.40 into your £500 overdraft
  since 14 September"* are gone, because the reported day can no longer be in the past. An account
  that is already under and stays under alerts about **tomorrow**, with no payment to blame:
  *"You'll be £212.40 into your £500 overdraft on 16 September."*

🚨 **Money arriving BEFORE the dip is named.** `nextMoneyIn` only looks *after* the dip, so a
deposit landing between tomorrow and the dip was invisible and the message fell through to *"Nothing
more due in before 29 September"* — literally true, and read as "nothing is coming" when £100 had
come and simply was not enough (Adam, 2026-09-22, on a real alert). `moneyInBefore` carries it, and
the body says so: *"…leaves you £31.66 short, **despite £100.00 due in on 23 September**. Nothing
**else** due in."* The "else" is load-bearing — "more" contradicts the clause that just named some.
(That sentence used to end "…before 29 September"; see the 2026-09-23 note above for why the date
had to go.) It is already inside the figure; naming it only explains why the figure is
what it is.

| Watched | Not watched |
|---|---|
| Each person's personal current account | `SavingsPot` — entirely. There are **two** pot types and only `Pot` is in scope |
| Every active `Pot` where `isCoinJar !== true` | A Coin Jar. One emptying is it working |
| The joint account | Credit cards. A balance owed is not a balance held |

### The floor, and the two severities (PROMPT-15)

`overdraftAmount` on `PayCycleConfig`, `JointAccountConfig` and `Pot` is **how far below zero that
account may go** — positive, `0` = none, **not** effective-dated (§1.32b), and read by nothing but
this alert. A `numeric not null default 0` column on each of the three tables, with a CHECK
forbidding a negative, because hand-editing a row is a documented workflow (§1.30) and a negative
would invert the floor to +£500.

🚨 **A balance cannot pass its floor — the bank declines the payment.** So the two severities
describe different things and take different numbers:

| Severity | Describes | `amount` means |
|---|---|---|
| `'overdraft'` | A state that really happens | How far **below zero** |
| `'shortfall'` | A state that **cannot** happen | How much you are **SHORT BY** |

With `overdraftAmount: 0` there is no `'overdraft'` severity at all — below zero IS running out.

**Three separate lines honour the floor** and the third is the one that gets missed: the dip test,
the `amount`, and **`recoversOn`** — back above zero for the heads-up, back within the limit for
out-of-money.

### Cadence: nightly vs Sundays

Out-of-money repeats every evening. The overdraft heads-up fires **Sundays only** and is suppressed
while the cleared balance has not reached £0 since the last one — **self-clearing**, so someone who
lives in their overdraft goes quiet without turning anything off.

🚨 **Both rules live in the ENGINE, not in SQL.** `alert_households()` keeps saying one thing —
*"it is 20:00 in London"* — and `alertsFor()` derives the weekday and applies the suppression, where
the severity is known. A weekday in the SQL would split one rule across two languages.

🚨 **The dedupe key carries the severity** —
`shortfall:<severity>:<kind>:<account_id>:<user_id>:<london_date>`. Not for deduping (the date does
that) but so `last_overdraft_alerts()` can find the last **overdraft** alert rather than the last
alert of any kind.

🚨 **`alertsFor` returns `{ send, withheld }`** and the Edge Function reports `suppressed` and
`claimed` separately. The suppression and the dedupe both produce silence, so one counter would let
a 30-minute-cron test pass whether or not the suppression existed. The suppression is evaluated
**before** the claim, so a withheld alert never reaches the dedupe and reports honestly.

**Recipients:** the account's owner; joint has two owners. That single sentence is the whole rule,
and a `Pot` is never joint, so a pot alert has exactly one recipient.

### Where it runs, and why there is only ONE engine

The `ledger-alerts` Edge Function runs **this app's own TypeScript**, bundled by
`scripts/build-alert-engine.ts` from `src/lib/powersync/alertEngine.ts` into
`silver-octo-invention/supabase/functions/ledger-alerts/_engine.js`.

PROMPT-14 §0b Q5 originally chose to reimplement the projection in SQL and accepted a second
implementation of pay cycles, loans, cards and round-ups as the cost. **Edge Functions are Deno**,
and this engine is environment-free — every `verify-*` script runs it in Node — so the server runs
the real thing instead. 🚨 **Do not move the logic "closer to the data".** That was considered and
rejected, because the two engines would drift with nothing to say so.

What replaces that risk is mechanical and loud: `verify-alert-engine-bundle.ts` fails the sweep when
the committed bundle is no longer what `src/lib` produces, and proves behaviourally that bundle and
source find the same shortfalls over the three real backups. **After any `src/lib` change the alert
path can reach, run `npx tsx scripts/build-alert-engine.ts`** — the sweep will tell you if you
forget.

`ALERT_TABLES` is derived from the table registry rather than listed in the function, so it cannot
fall out of step with the schema and compute an alert from an incomplete ledger.

### 🚨 What the first real run taught (2026-09-22)

Both of these were invisible until the 20:00 gate was lifted for UAT, and both killed the whole run
before a single notification was sent.

1. **`42501 permission denied for table household_members`.** `service_role` could SELECT **0 of
   30** tables in `shared_finance_ledger`: Supabase grants it the `public` schema, and a custom
   schema gets nothing. It hid for months because **every earlier Edge Function call went through a
   `security definer` RPC**, which runs as its owner and bypasses the caller's grants entirely —
   `ledger-alerts` is the first function here to read tables directly, because the engine needs the
   whole household. Fixed by `20260922200000`, which grants usage + SELECT **and sets default
   privileges** so the next `create table` is covered.

2. **`"[object Object]" is not valid JSON`** — the jsonb shape difference in §38. The engine is
   shared with the app, which is the point; that is also what puts two wire formats through one
   parser.

🚨 **The lesson that outlives both: a gated code path is untested code, however many times the job
has "run".** Every run for days returned `"gated":true` and stopped before the first table read, so
"the cron has been green all week" meant nothing. Exercise a gated path deliberately — lift the
gate, or call the function by hand — before believing it works.

🚨 **And a check fed by the writer cannot find a wire-format bug.** The bundle check fed the engine
rows built by the app's own `toRows()` and had never once seen a PostgREST response — and all three
real backups have **empty** histories, so `j()` returned at its `if (v === '')` guard and never
reached the broken line. Every assertion passed while testing nothing. §5 now asserts the number of
jsonb columns it actually parsed is non-zero, so it cannot go vacuous again.
(`MIGRATION-LESSONS` §62, §63.)

### The server side

`20260922120000_shared_finance_ledger_alerts.sql`. Two tables — `push_subscriptions` (one row per
**device**, id derived from the endpoint) and `notification_log` (the claim table, whose `id` **is**
the dedupe key) — and four `service_role`-only functions. Neither table is in the `powersync`
publication and neither may ever be: a push endpoint is a capability URL.

🚨 **The gate is `= 20`, not `>= 20`.** pg_cron runs in UTC, so the job runs hourly and the SQL
returns nothing unless it is the 20 hour in London — no drift across the clock change. The dedupe
makes a looser gate *safe*, which is exactly why someone will loosen it.

🚨 **The dedupe key carries the London date:**
`shortfall:<kind>:<account_id>:<user_id>:<london_date>`. A shortfall is a *state*, not an event.
Listly's keys are event-shaped and are the worked example being copied — drop the date and the alert
fires once and never again.

### The app side

`src/lib/powersync/push.ts` and `pushState.ts`, plus the Account modal's card and `public/sw.js`
(push only; **no `fetch` handler**, so the worker can never pin an old build).

🚨 **The toggle branches on `Notification.permission`, never on toggle history.** Toggling the app
switch off does not revoke the OS permission, so the ordinary second toggle is still `'granted'` and
must just work, silently. Only `'denied'` gets the Settings instruction.

🚨 **The state is per DEVICE.** It reads from whether this browser's own subscription row exists on
the server. A user-level flag would render ON on a second phone that has never registered, and that
phone would then receive nothing while claiming to be on.

**A subscription belongs to a service-worker SCOPE; permission belongs to an ORIGIN.** So this app
and Listly cannot share subscriptions — different registrations — but a phone that already allowed
Listly arrives here already `'granted'` and sees **no prompt**. That is correct, not a bug.

**No email path, ever.** A phone without permission receives nothing, which is why the toggle
distinguishes five ways of being off rather than one.

**There is no deposit alert**, deliberately (§0b Q7, cut 2026-09-22). The hourly cron exists to hit
the 20:00 gate, not as an invitation.

---

---

## 46. The cycle statement

A single self-contained HTML file the app generates from a date range: opening figure, every payment
in the window with a running balance, and the projected closing figure — one section per card in the
Home deck. It regroups itself (by direction, day, category, and as a full pivot), prints to A4, and
works with no network at all. Built 2026-09-24.

### The one rule everything else follows

🚨 **The statement is a SERIALISER, NOT A SECOND ENGINE.** Every figure comes from the same functions
the Home page's own cards use. Re-deriving any of them would give the app two numbers, both claiming
to be the balance, with nothing on either screen to say which is wrong. `computeProjection` is itself
a thin wrapper over `computeProjectionToDate` for exactly this reason; the statement follows that
precedent rather than inventing anything.

| The statement needs | It uses |
|---|---|
| Which sections exist, and their order | `buildDeck(data)` (`src/lib/deck.ts`), **minus `kind === 'household'`** |
| Personal rows and figures | `computeProjectionToDate` |
| Joint / pot rows | `computeJointAccountProjectionToDate`, `computePotProjectionToDate` |
| Savings pot rows | `buildSavingsPotScheduleRows`, with an explicit window |
| Loan rows, and the capital/interest split | `buildLoanLedgerRows` — the amortisation engine's own rows |
| Credit-card balances | `cardBalanceAsOf` |
| The cycles the window spans | `cyclesInRange`, which walks `resolveCycleBounds` |
| Row order | `compareByDateSalaryFirst` |
| Money formatting | `formatCurrency` |

`src/lib/statement.ts` builds the payload; `src/lib/statementFile.ts` is the Vite-only half that
imports the template with `?raw` and hands the result to `shareOrDownloadFile` (extracted from
`downloadLedgerBackup`, the share path already proven on the phone).

### Generating one is a single substitution

`src/statement/statement-template.html` ships in the repo, reviewable in a diff, with exactly one
`__DATA__` token. `renderStatementHtml` replaces it with the payload and that is the whole build.
The token's presence is asserted, never assumed: a template that silently stopped substituting would
produce a file that throws when opened, and the failure would arrive on a phone rather than in a test.

🚨 **`?raw` inlines the template at build time — it is never fetched.** The statement is identical
in all three ledger apps, and `personal-ledger` is permanently offline by design: a fetched template
would fail silently on the app that can least afford it, so none of them fetch it. Anything running outside Vite (every verify script) reads the file from disk instead,
which is why `renderStatementHtml` takes the template as an argument rather than importing it.

### The traps

🚨 **A loan folds by CAPITAL, not by cash.** Paying a £171.93 instalment reduces what you owe by the
capital part only; the interest is a cost, not a reduction. Folding the cash amount overstates the
debt by the whole interest bill and still looks entirely plausible.

🚨 **A loan's rows come from `buildLoanLedgerRows`, not from the loan card's transactions.** Both
were tried. An ad-hoc overpayment lives on the loan (`loan.overpayments`), not in
`data.transactions`, so it has no transaction row to fold — the statement closed at £4,980.30 against
the engine's £4,730.30, understating the payment by the whole £250. The Home card survives that
because its section *closing* figure comes from the schedule; a statement printing a balance on every
row cannot.

🚨 **Generation starts at the CURRENT cycle's start, never the window's.** A statement reaching into
past cycles is served by stored history, which is complete because `autoClear.ts` materialises every
occurrence as it falls due. Generating into the past would invent occurrences for bills since deleted
or changed — rows that never happened, in a document that reads as a record of what did.

🚨 **The file never computes a balance.** A row's running balance is a fact about that row, produced
by the app. Trimming the view in the file does not change it. The file sums and groups; it never folds.

🚨 **The displayed label is never the sort key.** Cycles came out newest-first because `"14 Oct…"`
sorts before `"14 Sep…"` alphabetically. Every dimension carries its own ordering key.

🚨 **The reader never sees the word "payee".** The payload and every visible label say
*description*, and the value is the Home page's own row label (`t.note || category || t.type`,
`transactionLabel`) — **not** `Transaction.payee`, which the ledger list has never rendered. The
column mixes counterparties with plain descriptions and holds incoming money too, where nothing in
the cell is a payee at all.

🚨 **Row ids are positional, not the transaction's own id.** A generated occurrence carries a fresh
`nanoid` on every call, so two statements built from identical data would share no row and could not
be diffed.

🚨 **The projected figure is quoted at the WINDOW'S END, never the last row's date.** A window
running to 24 Dec whose last payment falls on 27 Nov once read "Projected balance, 27 Nov", which
says the projection stops there and disagrees with the app. Only the label follows the window; the
figure is still the last row's balance.

🚨 **The starting balance is the figure the table reconciles from** — starting balance + every row =
the closing figure, checkable without reference to the app. It is deliberately *not* the account's
own reconciliation balance, which can be months old and appears on no screen. That reconciliation is
asserted on every cash card, and deliberately **not** on loans or credit cards, where it is false by
design (capital folding, and a card's own replay through `cardBalanceAsOf`).

### The view it opens in

The file opens in **Statement**, **Flat** (one list, no day groups), on **Full cycles**. Per day is
one tap away under Group. `verify-statement-reset.ts` evaluates the `state` literal itself and
asserts all three, with a control that a Per-day literal reads as `day`.

### Reset to default

The View row's **Reset to default** puts every view setting back as the file opened — View, Group,
Range, Preset, Layout, Subtotals, Value, Show cleared, both filters, the pivot fields and every
collapsed group. The account being viewed and the theme are kept (`KEPT_ON_RESET`). It is disabled
while nothing differs.

- The default is a snapshot of the `state` literal taken **before start-up writes to it**, and the
  reset copies every key of it, so a setting added later is covered without a list to forget.
- "Show cleared" and the Direction filter are read from the DOM and never set by `render()`, so the
  reset sets them back itself; otherwise the controls show the old choice over a table showing the new.
- It has its own class (`resetbtn`): `verify-cycle-statement.ts` counts the two Expand / Collapse all
  actions by `allbtn`.

`verify-statement-reset.ts`.

### Getting it out of the app

One button at the bottom of Home — not per card, because one file covers the whole deck. It opens a
range picker offering **Cancel · Preview · Save**, with **Save as: Statement (HTML) | Spreadsheet
(Excel)** above them. Preview is offered only for HTML — the workbook has nothing to show in the
app — and opens *over* the picker, which stays mounted beneath it, so closing the preview returns to
the same dates.

🚨 **The Share Sheet is given the file and nothing else.** iOS shares a `title` (or `text`) passed to
`navigator.share` as a second item, so Save to Files writes a `.txt` holding it beside the export —
every backup and statement alike, since all of them go through `shareOrDownloadFile`. It cannot be
seen without an iPhone, so `verify-statement-workbook.ts` asserts the call itself.

🚨 **You cannot highlight dates in a native picker, and the app does not try.** `<input type="date">`
renders its calendar in an OS-controlled shadow root; on iOS it is the system picker. So the window
is chosen from **a list of real cycles**, where a cycle boundary stops being a hint to spot and
becomes the thing you tap. "Exact dates" keeps the native inputs with cycle boundaries as chips
beneath — and the chips *set* the input rather than captioning it. Cycle bounds are committed from
`resolveCycleBounds`, never re-parsed from a label.

🚨 **THE SAVED FILE CANNOT BE READ ON AN iPHONE, AND THAT IS WHY THE APP SHOWS IT.** A saved `.html`
opens in the Files app's Quick Look, which renders markup but does **not** run scripts — the controls
appear and the table does not — and iOS no longer offers "open in Safari" for a local HTML file.
**Preview** renders the identical bytes in an `srcdoc` iframe inside the app, where scripts run
normally. One renderer, one set of figures: a React re-implementation of the statement would be the
two-engines mistake this whole design exists to avoid. The file still matters — the laptop, printing,
and keeping a copy — and the picker says so beneath the buttons.

Cycles that hold no data are **not offered**: a row of greyed "no data" entries is clutter, not an
explanation. A cycle that straddles the reconciliation point is offered and tagged *partial*, because
silently passing off a half-empty cycle as a whole one is the same class of problem as omitting one.

### The Excel workbook

`src/lib/statementWorkbook.ts`. One sheet per statement card, one row per transaction across the
**whole cycles** in the payload, and 20 columns: Date (a real Excel date), Cycle, Description,
Category, Type, Direction, Amount, the card's balance (headed with its own label — Balance, Pot
balance, Owed, Card balance), Status, Payment method, Payee, Note, Owner, From, To, Linked to,
Source, Capital, Interest, Rounded up from. No totals, no bands, no highlighting; a frozen header
row and a filter on it.

🚨 **A third destination for the same rows, not a third engine.** `buildStatementDetail` builds the
payload and, beside every row, a `StatementRowDetail` in the same pass — `buildStatementPayload` is
now a wrapper over it — so every figure in the workbook is the HTML file's figure by construction,
and the Balance column is the row's own running balance, never a re-fold. The details are not in the
HTML payload (the file shows none of them), which is byte-identical to before they existed.

- **Dates are serial day numbers computed in UTC from the ISO digits.** A local-time `Date` lands a
  BST row on the day before.
- **Sheet names are made safe and unique**: `[]:*?/\` removed, at most 31 characters, and a second
  card with the same label (ignoring case) gets " (2)". Excel refuses the whole file over one
  duplicate.
- **XML 1.0 cannot carry most control characters**, and one pasted into a note makes Excel refuse
  the file; they are stripped.
- **Written by hand**, as SpreadsheetML parts zipped with `fflate` (bundled — `personal-ledger` is
  offline), because the app only ever writes one simple shape of sheet. Each autofilter carries its
  `_xlnm._FilterDatabase` defined name, without which Excel "repairs" the file on opening. A fixed
  zip timestamp makes the same data the same bytes.

### What proves it

| Script | What it covers |
|---|---|
| `verify-cycle-statement.ts` | 189 assertions against a statement **the app generated**, through the real template — sort order, the grand total across five pivot shapes, collapse arithmetic, the control audit, the window labels |
| `verify-cycle-statement-matches-home.ts` | Every row and balance against what Home renders, with a control that moves one penny and proves the comparison can fail |
| `verify-statement-picker.ts` | The offered cycles are real and round-trip through `resolveCycleBounds`; the default window equals `horizonCycles(…, 'three_cycles')`; a control that moves the reconciliation date and proves the list shortens |
| `verify-statement-reset.ts` | The view the file opens in (Statement, Flat, Full cycles), and what Reset to default restores |
| `verify-statement-workbook.ts` | Reads the `.xlsx` bytes back and compares every row of every sheet with the payload — date, amount, balance, description, split — on the fixture and three real backups; well-formed XML; sheet names; dates across BST; the share call; and controls that a one-penny change or a dropped row is caught |

**The single most valuable assertion** is that the grand total is unchanged across five different
pivot shapes. A pivot that silently changes a total while looking right is the failure the whole
design guards against.

🚨 **Two classes of defect here are invisible to the suite**, and were both found by a person looking
at a phone: the picker's lists opened scrolled to the bottom (`offsetTop` measures from the nearest
*positioned* ancestor, and the scroll container was not positioned), and the three figure tiles
wrapped to a 2x2 grid with an empty cell (`auto-fit` at a 190px minimum fits exactly two columns on a
phone). There is no DOM in the sweep. Layout and scroll are checked by looking.

📍 **This section is §36 in `personal-ledger`.** The numbers diverge because §36–45 here are the sync
layer. That is why every code comment cites it by NAME — `TECHNICAL.md §"The cycle statement"` — and
never by number: one citation has to be true in three repos at once.

**Nothing about the statement is sync-specific.** It reads the engines and writes a file; it touches
no Supabase table, no PowerSync stream and no `writes.ts` mutation, which is why it produced no
`DIVERGENCE.md` row.

---

## 47. Household page visibility


Once `data.people` holds more than one person, **Wallet, Bills, Transactions and Borrowing list only
what belongs to the person this device is** (`primaryPersonId`). `lib/householdView.ts` is the whole
rule: `isSharedHousehold`, `isSomeoneElses`, `visibleToMe`, `touchesJointAccount`.

| Page | What is filtered |
|---|---|
| Wallet | Pots, Savings, Pensions — and their section seeds, post-import resync and empty states. **Salary is not**: that section shows the household's earners |
| Bills | The bill list, and the location chip row, which now only offers a location in use among the bills it can show |
| Transactions | All four pills, the recurring-deposit rows, the past-overpayment lists, the "log one against" pickers, and the Transfer and Overpayments pills' own visibility |
| Borrowing | Loans and credit cards. `existingLoans` is deliberately still the whole set — the new-loan form checks a name against every loan in the household |

Three rules that look like edge cases and are not:

- **Unowned is not someone else's.** An `ownerId` of `''` means nobody in particular, and every
  joint bill in a two-person household carries one. Those rows stay visible to everyone: a bill
  nobody can see is a bill nobody pays.
- **A dangling owner is not either.** An `ownerId` naming a person who no longer exists stays
  visible, because the alternative is a row that has silently vanished from every page with no way
  to reach it.
- **Joint is shared.** A joint bill, a joint transaction and a transfer with a joint endpoint are
  listed whatever their `ownerId` says. A transfer is judged on `fromLocation`/`toLocation`, never on
  its derived `location`.

🚨 **It is a view filter and nothing else.** Every engine still receives the whole dataset: the
projections, auto-clear, the pot and savings-pot ledgers, the credit-card replay, the loan
schedules, Home's Household and Joint cards, and the statement. A hidden bill is still deducted; a
hidden pot is still funded.

**THE TRAP:** narrowing `data` once, high up, and passing the smaller object down. It reads as
tidier and it silently rewrites the household's money — the other person's bills stop being
deducted, their pots stop being funded, and every household figure quietly becomes a single-person
figure with nothing on screen to show it. `verify-household-view.ts` walks `src/lib` and
`src/context` and fails if anything there imports `householdView`, and proves the other half
directly: a bill of the other person's is absent from the Bills list while
`computeHouseholdProjections` still generates its payments — with a control proving that check
reads *that* bill rather than any row.

**Not filtered, deliberately:**

- **Home.** `lib/deck.ts` already builds the hero deck as `myBillsPots` / `myCards` / `myPots`, each
  `personId`/`ownerId` `=== primaryPersonId && active`, and the loan card filters the same way — so
  the other person's pot, card and loan never had a hero card. Home is *stricter* than this filter:
  an unowned pot gets no hero card but is listed on the pages. No real backup has an unowned pot,
  savings pot, card or loan; `''` appears on bills and transactions, which Home reaches through the
  projections rather than the deck.
- **The transfer wizard's destination picker.** `buildTransferLocationOptions` may offer any pot: a
  jar you cannot empty is a trap, and a transfer is allowed in and out of any location. Pinned by
  `verify-coin-jar-restrictions.ts` as well, so the two checks cannot drift into contradiction.
- **Form pickers** — the card picker inside the expense editor, the pot pickers inside the loan and
  bill funding editors. They decide where money goes, which is not visual filtering.

### Whose transfer is this?

The joint exemption above is what makes the question real: on Transactions →
Transfers, a transfer in or out of the joint account is listed whoever owns it,
so it may be the other person's with nothing on the row to say so.
`components/OwnerBadge.tsx` names the owner, on both row types on that page —
one-off transfers on the date line, recurring ones on the frequency line.

**The badge marks the exception, never every row.** Badging all of them prints
the viewer's own name on nearly every line; no badge means "mine", exactly as
the Bills page's "Joint" and pot pills work. An unowned row gets none, and with
one person in the app none can render.

🚨 **The obvious rule is wrong.** `ownerId !== primaryPersonId` is true for an
*unowned* row in a single-person household, so a page written that way badges a
lone user's own data. The page asks `isSomeoneElses`, which requires the owner
to be a person who exists and is not me. `verify-owner-badge.ts` carries that
single-person control with the naive rule as its counter-example.

It is the same neutral outlined pill as the bill badges rather than a fill of
`Person.color`: that field is not used as an identity colour anywhere in this
app, so white on whatever it holds would be an untested contrast gamble, and an
outlined pill reads against any background.

The Transactions pill is deliberately NOT badged — only Transfers.

---

## 48. The laptop view

At **1024px wide and 500px tall**, and up, the app is laid out for a laptop. Below that it is the phone
layout, unchanged. `lib/laptop.ts` holds the rule (`WIDE_QUERY`) and the per-device state;
`lib/useWide.ts` follows the query live, so resizing a window switches layout without a reload.

> 🚨 **The height clause keeps phones out.** The manifest does not lock orientation, and an iPhone on its
> side is 844–932px wide but under 500px tall. A width-only query would put a sideways phone into the
> laptop view.

> 🚨 **The laptop view is layout only.** Every figure it shows comes from the same function the phone
> calls. The three it adds are built from the engines' own occurrences, never from a headline amount:
> `lib/billSummary.ts` (Bills' tiles and Next column), `lib/recurringSummary.ts` (Recurring's tiles and
> Next column) and `lib/overpaymentSummary.ts` (interest saved: the loan schedule run with and without
> the overpayments, against the nominal loan `loanFinishInfo` uses). Each has a verify script whose
> control computes the headline-amount way and fails.

### The rail (`components/Rail.tsx`)

The bottom pill becomes a side rail: the app's logo and name, the six tabs, and the current pay cycle
(from `horizonCycles`, the same bounds Home's "This cycle" uses). The logo is `./icon-192.png` and the
name is the page's `apple-mobile-web-app-title`, so the one shared file shows each ledger app's own
artwork and name. It is **expanded by default**; the button at its foot collapses it to icons, whose
names show in an instant label on hover or focus (`data-tip`, styled in `index.css`).

A collapse is remembered per device in `ledger:laptop-state:v1` as `railExpanded`. 🚨 **Only the button
writes it; absent means expanded.** A store that writes its default on first load can no longer tell a
choice from a default. All the ledger apps share one origin, so they share this key on a device —
harmless for a layout preference, and the reason it must never hold anything else.

### The right-hand panel (`components/RowSheet.tsx`)

What opens as a bottom sheet on the phone opens on a laptop as a panel **docked** in a right-hand column
of the page (`LaptopPanelLayout`): opening a row narrows the page beside it, the page stays usable (no
backdrop, so opening another row swaps the panel — `useOneOpenRow`), and the X or Escape closes it.
`SheetOnLaptop` puts a surface that opens in place on the phone (an add form, a row's edit form) into the
panel on a laptop and leaves the phone as it was. Every other bottom sheet opens as a centred dialog,
from one rule in `index.css` whose media query must stay `WIDE_QUERY` word for word.

> 🚨 **A page with a docked panel must narrow without wrapping.** Rows of tiles share the width
> (Wallet's pay periods are one `grid-flow-col` row) rather than pushing the last tile onto a row of its
> own. Table cells wrap onto a second line rather than truncating, so a long name stays readable.

A panel reads in the laptop order — the amount, the item's facts, "Edit details" (every other field),
its upcoming payments already open, then Save and Delete. That order is **CSS `order`** inside the
existing edit forms (`PeriodEditor`, `BillEditPanel`, `RecurringTransactionEditPanel`, the recurring
transfer editor): the markup keeps the phone's order, and every field and save path is the phone's.

### The pages

- **Home** — the header holds the horizon (one segmented control), a labelled Filters button and
  Statement. On the left: the front card, every deck entry as a list (`DeckRowContext` turns each
  `BankCard` into a row with the same figure the fanned stack shows), and Personal's "in and out" card.
  On the right: the ledger as one flat table that **never collapses** (Date, Description, Category, Paid
  from, Amount, Balance), with a Today line and, for Next 3 cycles, a heading per cycle.
- **Wallet** — Manage people, Pay cycle settings and Rebalance in the header. Only this device's own
  person's salary is shown, always open, with its pay periods as tiles and History as a button; the
  salary's end date is in its settings. Savings, Pots, the Joint Account, Pensions and Backup follow as a
  grid of cards of equal height per row; each item's logging, recurring transfer, ledger and icon are in
  its panel.
- **Borrowing** — loan and card tiles; the selected one's upcoming repayments as a table; Calibrate
  interest, Overpay, Settle and Edit open the panel on that action (`LoanEditPanel`'s `initialAction`).
- **Bills** — Search, three tiles, and a table with each bill's Next payment.
- **Transactions** — one-off transactions, Recurring (tiles; going out / coming in / into savings and
  pots), Transfers (From tiles; the selected From's transfers) and Overpayments (tiles; a card per loan
  and credit card) as tables. The add form is one page, with the wizard's own state and `commitSave`.
  Category is buttons — the most used, then More… — wherever one is picked (`CategoryPicker`, ranking
  through `useOptionalLedgerData` so it still renders outside a provider).
- **What-if** — the combined view as three figures with its full breakdown one click away; the scenarios
  as cards with their own "Include in combined view"; the selected one's actions (the phone's
  `renderAction`) and full impact (`ImpactSummary`'s laptop form keeps every card and line).

> 🚨 **`SwipeToDelete` takes pointer capture only once a drag starts.** Captured on `pointerdown`, a
> mouse click is delivered to the swipe wrapper instead of the row under the pointer, so clicking a row
> never opens it. Touch is captured to its target implicitly, which is why phones never showed it. On a
> laptop its delete button is hidden until a drag starts, so its red edge never shows at the corners of a
> closed row.

### Checks

`scripts/verify-laptop-state.ts` (the stored state, the breakpoint, the docked panel, the tiles that
never wrap, the never-collapsing ledger, the swipe capture), `verify-bill-summary.ts`,
`verify-recurring-summary.ts` and `verify-overpayment-summary.ts`. The phone layout is checked by
screenshot: build the previous `main` and the branch, and compare every page at 390px pixel for pixel —
after `document.fonts.ready`, or font-loading timing reads as a difference.

---

## 49. Rebalance at the end of a day, money paid in from outside, person-to-person transfers

### An opening balance at the END of its date (`lib/openingBalance.ts`)

Every account ledger counts from its opening balance: `t.date >= openingDate`. Rebalance types the
bank's figure, which already reflects everything that cleared that day, so counting that day again
applied it twice. `openingExcludesDate: true` (on `PayCycleConfig`, `SavingsPot`, `Pot` and
`JointAccountConfig`) means the balance is as at the **end** of its date; the ledgers count from
`countsFrom` — the day after — via `potOpening()`, `accountOpening()` and `countsFromDate()`.
Covered: `projection.ts` (stored filter and range start), `potLedger.ts`, `savingsPotLedger.ts`,
`jointAccountLedger.ts`, `autoClear.ts` (three floors) and `salaryLedger.ts`' closed paydays.

- Only Rebalance sets the flag (`RebalanceAccountsModal` → `openingExcludesDate: true`). Setting an
  account up, or editing its opening balance in settings, still counts its own day: a deposit on the
  opening day must count. `applyOpeningEdit()` clears the flag when any other edit changes the
  balance or the date. **The trap:** changing `>=` to `>` everywhere breaks account creation.
- Savings interest walks still start from `pot.openingDate`: interest accrues on the balance from that
  date whichever end of the day it was taken at.
- Labels read "end of <date>" when the flag is set.

Check: `verify-rebalance-excludes-date.ts` (control: an un-flagged opening still counts its day).

### The sign of an opening balance (`components/NumberInput.tsx`)

`allowNegative` draws a **+ / −** toggle beside the box and keeps `inputMode="decimal"`: iOS's
decimal and numeric pads have no minus key, and the only inputMode with one is the full keyboard.
The box holds the amount; the toggle holds the sign; `onChange` receives the signed text. A minus
typed or pasted flips the toggle. The input precedes the toggle in the DOM (drawn after it with
`order-first`) because a wrapping `<label>` focuses its first labelable child, and a button is one.
Opted in: Rebalance, pay-cycle settings and setup, the joint account, a new pot and the Coin Jar. Not
a savings pot's opening balance, and never an overdraft (a negative overdraft inverts the alert
floor). Check: `verify-number-input.ts`, both directions.

### Money paid in from outside onto a card or savings pot (`lib/outsideIncome.ts`)

An `income` transaction or recurring template with `location: 'credit_card'` (+ `creditCardId`) or
`location: 'savings'` (+ `savingsPotId`) is money that arrived there from outside the household — a
refund, someone else paying the card. It is **an overpayment with an external source**: not a refund
type, and not a minimum payment.

- **Card.** `withCardCredits()` / `cardActivity()` hand the card engine those rows (and future
  template occurrences, which `generateMinimumPaymentTransactions` cannot otherwise see) as
  payments. `cardBalanceAsOf`, `windowBalance`, `paymentsBetweenCloseAndRangeStart`,
  `pendingLumpPayments` and `totalPaidForCard` count them; the cycle sections list them with
  `sourceType: 'outside_income'` (display only). Every card caller passes `cardActivity(data)`.
- **Savings.** `savingsPotActivityDelta`, the interest daily-balance walk and
  `generateSavingsDepositTransactions` count them as deposits.
- **Nothing of the household's is debited.** The location is new rather than a marker on
  `'personal'`, so every `location === 'personal'` filter excludes it by default and only the card
  and savings engines opt in. **The trap:** reusing `credit_card_payment` with no `sourceType` would
  make it the minimum payment (APP-KNOWLEDGE §1.15) and debit the current account.
- `autoClear.ts` Step 4b materialises the templates from the target's floor. Deleting the card or pot
  drops its templates (`deleteReassign.ts`, `reconcilePersonReferences`).
- The forms offer the savings pots and "Credit Card: name" for **income** only, and skip the
  payment-method step. `RecurringTemplate.location` is `RecurringTemplateLocation`; `bills.ts`'
  `billLocation()` narrows it back for bill-only code.

Check: `verify-external-money-in.ts` (the minimums equal the same amount logged as a lump payment).

### Person-to-person transfers (`lib/personTransfer.ts`)

One transfer row, owned by the sender: `fromLocation {type:'personal'}`, `toLocation {type:'personal',
personId: <recipient>}`. Offered in the **To** list only when From is your own Current Account and
there are two people (`personTransferOptions`). No mirrored pair, so nothing can drift.

- The recipient's projection takes the sender's rows and templates through `asIncoming()`, dated by
  the template owner's pay cycle (`payCycleForTemplate`, APP-KNOWLEDGE §1.31c).
- Visibility: a transfer naming you as recipient is yours to see, edit and delete. The sender sees
  **Sent**, the recipient **Received**; `transferGroups` files it under the sender on the
  recipient's device. Labels pass `people` (`transferLocationLabel`, statement).
- `locationsEqual` and `transferLocationKey` (`personal:<id>`) include `personId`;
  `categoryForTransfer` gives the joint-transfer category. Household's combined figures do not move.
- A dangling recipient falls back to the sender's own account (`reconcilePersonReferences`).

Check: `verify-person-transfer.ts`.

### The sync columns

Migration `20261109120000` adds `opening_excludes_date` (pots, savings_pots, pay_cycles,
joint_account), `recurring_templates.savings_pot_id / credit_card_id / transfer_to_person_id` and
`transactions.to_person_id`, and widens `transactions.location` (+`credit_card`) and
`recurring_templates.location` (+`savings`, `credit_card`). The ids are plain text, never foreign
keys: deletes upload child-tables-first, so an FK would reject a card's or person's delete with a
23503, which the connector discards. `transferUp/transferDown` carry `personId` on a TO end only. The
migration must be applied before this build uploads (MIGRATION-LESSONS §34: an unknown column is retried forever; a
location the CHECK does not allow is a 23514, discarded). The ledger-alerts bundle (`_engine.js`)
carries the same mapping and is redeployed with it. Check: `verify-outside-money-person-transfer-sync.ts`.
