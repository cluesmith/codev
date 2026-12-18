# Builder thread — #2462

- Specify: Porch handed me the initial spec; there was no existing #2462 spec at the prescribed path. The issue has no Baked Decisions heading; the architect's instruction preserves the issue design and requires stopping on any mismatch with existing code.
- Blocked before drafting: local machine Attention includes tracked requests with full QA, while the peer read has no requests at all. Asked the architect to settle the local/peer contract; recommended a distinct fixed-metadata follow-up list on both with no QA or change to prior request exposure.
- Specify: Architect confirmed a distinct metadata-only `workspaces[].followups[]`, active entries only on both machine reads. Local request data stays as is; peer gains no request data. Drafted the spec on that basis.
- Specify review: both configured lanes requested changes. Tightened bounds and peer continuation; separated local dashboard full-thread payloads from CLI/peer metadata-only views; pinned stopped/removed/copied workspace behavior, refused answer forms, and counts. Rebuttal filed with Porch.
- Plan: proposed three atomic phases: isolated durable storage/history, CLI and workspace API/scheduler, and page plus peer read. Plan concentrates the last slice on browser verification and proving the metadata-only boundary.
