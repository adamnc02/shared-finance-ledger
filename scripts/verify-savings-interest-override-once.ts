// Editing a savings pot's interest payment must change that payment, once.
//
// The bug this prevents: an interest override was generated with no
// sourceType/sourceId, so dedupeKey returned null for it and
// autoClearDuePayments stored it again, under a new random id, on every
// pass. LedgerContext re-runs autoClear whenever the data changes, so the
// app added a copy of the edited amount without end, and the original
// payment stayed beside the copies. Checked here against the real engine:
// repeated passes, the edit action's own lookup, and the repair of data the
// old engine already wrote.

import { readFileSync } from 'fs'
import { migrateLedgerData } from '../src/lib/ledgerStorage'
import { autoClearDuePayments, removeDuplicatedInterestOverrides } from '../src/lib/autoClear'
import { isStoredInterestFor, newSavingsPot, savingsPotBalanceAsOf } from '../src/lib/savingsPotLedger'
import type { AppDataV2, SavingsPot, Transaction } from '../src/types/ledger'

let failures = 0
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? '✓' : '✗ FAIL'} ${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  if (!ok) failures++
}

const base: AppDataV2 = migrateLedgerData(JSON.parse(readFileSync(new URL('./fixtures/backup-2026-09-02.json', import.meta.url), 'utf-8')))
const personId = base.primaryPersonId!
const pot: SavingsPot = {
  ...newSavingsPot({ personId, name: 'Easy Access', openingBalance: 1000, openingDate: '2026-09-05', interestMethod: { type: 'daily_accrual_monthly_credited', aer: 4 }, color: '#000' }),
  id: 'eas',
}
const asOf = new Date(2026, 11, 7)
const interestRows = (d: AppDataV2) => d.transactions.filter((t) => isStoredInterestFor(t, 'eas')).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
const withOverride = (d: AppDataV2, date: string, amount: number): AppDataV2 => ({
  ...d,
  savingsPots: d.savingsPots.map((p) => (p.id === 'eas' ? { ...p, interestOverrides: [...(p.interestOverrides ?? []).filter((o) => o.date !== date), { date, amount }] } : p)),
})
/** The edit action's own logic (LedgerContext overrideSavingsInterest): a stored row is edited, else an override is written. */
function editInterest(d: AppDataV2, date: string, amount: number): AppDataV2 {
  const existing = d.transactions.find((t) => t.date === date && isStoredInterestFor(t, 'eas'))
  if (existing) return { ...d, transactions: d.transactions.map((t) => (t.id === existing.id ? { ...t, amount } : t)) }
  return withOverride(d, date, amount)
}
function settle(d: AppDataV2, passes: number): { data: AppDataV2; changedOnLastPass: boolean } {
  let changed = false
  for (let i = 0; i < passes; i++) {
    const next = autoClearDuePayments(d, asOf)
    changed = next !== d
    d = next
  }
  return { data: d, changedOnLastPass: changed }
}

const settled = settle({ ...base, savingsPots: [...(base.savingsPots ?? []), pot] }, 2).data
check('three interest payments stored before any edit', interestRows(settled).map((t) => t.date), ['2026-10-05', '2026-11-05', '2026-12-05'])

// ── 1. An override on a PAST, already-stored payment (how the bug was hit) is stored once, not every pass ──
{
  const { data, changedOnLastPass } = settle(withOverride(settled, '2026-11-05', 0.07), 6)
  check('override beside a stored payment: no new row after six passes', interestRows(data).length, 3)
  check('override beside a stored payment: autoClear settles (returns the same data)', changedOnLastPass, false)
}

// ── 2. The edit action changes the stored payment itself ──
{
  const edited = editInterest(settled, '2026-11-05', 0.07)
  const { data, changedOnLastPass } = settle(edited, 4)
  check('edit: still one payment on 5 Nov', interestRows(data).filter((t) => t.date === '2026-11-05').map((t) => t.amount), [0.07])
  check('edit: the stored auto-cleared row is the one changed', interestRows(data).find((t) => t.date === '2026-11-05')?.id, 'auto:savings_pot:eas:2026-11-05')
  check('edit: autoClear settles', changedOnLastPass, false)
  const before = savingsPotBalanceAsOf(pot, settled.transactions, asOf)
  const nov = interestRows(settled).find((t) => t.date === '2026-11-05')!.amount
  check('edit: the balance moves by exactly the change', savingsPotBalanceAsOf(pot, data.transactions, asOf), Math.round((before - nov + 0.07) * 100) / 100)
}

// ── 3. An override on a FUTURE payment is stored exactly once when it comes due, with a stable id ──
{
  const early = settle({ ...base, savingsPots: [...(base.savingsPots ?? []), pot] }, 1).data
  const future = withOverride(early, '2027-01-05', 0.07)
  let d = future
  for (let i = 0; i < 5; i++) d = autoClearDuePayments(d, new Date(2027, 0, 10))
  const jan = interestRows(d).filter((t) => t.date === '2027-01-05')
  check('future override: one payment once due', jan.map((t) => t.amount), [0.07])
  check('future override: stored under the stable auto id', jan.map((t) => t.id), ['auto:savings_pot:eas:2027-01-05'])
}

// ── 4. Repair: data the old engine wrote (original payment + copies of the override) ──
{
  const copy = (id: string): Transaction => ({ ...interestRows(settled).find((t) => t.date === '2026-11-05')!, id, amount: 0.07, sourceType: undefined, sourceId: undefined })
  const damaged = withOverride({ ...settled, transactions: [...settled.transactions, copy('aaaa1111'), copy('bbbb2222'), copy('cccc3333')] }, '2026-11-05', 0.07)
  const repaired = removeDuplicatedInterestOverrides(damaged)
  const nov = interestRows(repaired).filter((t) => t.date === '2026-11-05')
  check('repair: one payment left on 5 Nov', nov.length, 1)
  check('repair: the auto-cleared row is kept, at the edited amount', nov.map((t) => [t.id, t.amount]), [['auto:savings_pot:eas:2026-11-05', 0.07]])
  check('repair: other dates untouched', interestRows(repaired).filter((t) => t.date !== '2026-11-05'), interestRows(settled).filter((t) => t.date !== '2026-11-05'))
  check('repair: running it again changes nothing', removeDuplicatedInterestOverrides(repaired) === repaired, true)
  check('repair: autoClear runs it and then settles', settle(damaged, 3).changedOnLastPass, false)
  check('repair through autoClear: one payment on 5 Nov', interestRows(settle(damaged, 1).data).filter((t) => t.date === '2026-11-05').length, 1)

  // Control: a source-less row with a DIFFERENT amount is not one the bug made, so it is left alone.
  const other = { ...copy('dddd4444'), amount: 5 }
  const mixed = withOverride({ ...settled, transactions: [...settled.transactions, other] }, '2026-11-05', 0.07)
  check('repair control: a row with another amount is not removed', removeDuplicatedInterestOverrides(mixed) === mixed, true)
  // Control: no override for the date, no repair.
  const noOverride = { ...settled, transactions: [...settled.transactions, copy('eeee5555')] }
  check('repair control: no override for the date, nothing touched', removeDuplicatedInterestOverrides(noOverride) === noOverride, true)
}

if (failures > 0) {
  console.log(`\nFAIL: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nAll checks passed')
