# AGENTS.md — Pseudo (AnonDesk)

## Non-Negotiable Privacy & Architecture Rules

1. **Preserve the 4-stage detection order** (`src/utils/pseudonymizer.ts`):
   - **Vorlauf** — longest-first structured identifiers (Mod-97 IBANs, Case IDs, German addresses, custom regex) with protected spans so downstream regexes cannot create partial-match leaks (e.g. Luhn card inside IBAN, phone inside case ID).
   - **Engine** — validated German PII classes (`src/utils/validators.ts`: Steuer-ID ISO 7064, SVNR, eGK, Luhn cards, KFZ, dates, times, emails, phones, names).
   - **Nachzug** — user-approved Active-Learning terms (`rules.learnedTerms`).
   - **Restwort** — catches leftover surname fragments from detected multi-word patient names.
2. **Preserve 3-state round-trip verification (`Rundlauf`)**:
   - `verifyRoundTrip()` classifies output as `exakt` (`zeichengenau`), `wortlaut` (`im Wortlaut`), or `fehler` (`weicht ab`). Never silently ignore `fehler`.
3. **Preserve Regel-3 cloud output check**:
   - `checkCloudOutput()` inspects cloud responses for unknown/hallucinated `[TOKEN_XX]` placeholders and leaked plaintext PII before display.
4. **Synthetic-only test data (Regel 6)**:
   - Never commit real personal data, real IBANs/Tax IDs, `.env`, or API keys. All test fixtures must be strictly synthetic.
5. **Loopback-only local bridges**:
   - `src/utils/localBridge.ts` must only connect to `127.0.0.1` (`5050` / `8086`).
