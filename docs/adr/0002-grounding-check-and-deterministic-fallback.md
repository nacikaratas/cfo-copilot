# ADR 0002: Every number in an answer must come from a tool result, or the answer is replaced

- Status: accepted
- Date: 2026-12-14

## Context

A finance assistant that is fluent but occasionally invents a figure is worse than no assistant: the CFO cannot tell
which numbers to trust. Prompting ("never invent numbers") lowers the rate; it does not make it zero.

## Decision

`checkGrounding` (`src/domain/grounding.ts`) runs on every answer before it is shown:

1. Collect the **facts**: every number in the tool results (JSON numbers and numbers inside strings such as
   `"price 12.00% above the PO"`), the numbers in failed tools' error messages, and the numbers in the user's question.
2. Extract every number from the answer. Each token is read in **both notations** (English `1,234.50`, Turkish
   `1.234,50`), with scale words (`36K`, `233 bin`, `1.2 million`).
3. A number is grounded if some fact is within **half a unit of the last shown digit** (times the scale):
   `232,851` and `232.9K` round `232850.50` honestly; `230K` does not.
4. Identifier-like tokens (`2026-12-12`, `#35`, `RIM-26`, `NRD-2026-1207`) and integers 0-10 (list positions) are
   not checked.
5. If anything is ungrounded, or the model never finished within its budget (4 rounds, 8 tool calls), the shown answer
   is the **deterministic composer**'s (`src/domain/composer.ts`), written from the same tool results. The rejected
   numbers are stored in the message trace and shown in the console.

The offline planner (`FakeLlm`) uses the same composer, so the default demo is grounded by construction; the
`hallucinating-demo` provider exists to show step 5 (screenshot 04).

## Alternatives considered

- **Retry with feedback** ("you wrote 1,000,000 which no tool returned"): better prose, but more latency and cost, and
  it can fail again. A natural next step; the fallback stays as the floor.
- **Refuse** (day 14's citation check refuses unsupported answers): for a dashboard-like question the user still needs
  the figures, and here they are available from the tools.

## Limits (stated in the README)

- It checks numbers, not attribution: "cash is 166,500.00" when 166,500.00 is the *bank* balance passes.
- Sign-insensitive: "-62,500.92 unmatched" and "62,500.92 short" are the same fact; a sign flip is not caught.
- Small integers are exempt, so "3 open cases" when there are 35 would pass.
