# aspir-2299: Track a request, the Tracking list, a line to the Machine Manager

## Specify (2026-12-14)

- Read the requests feature as merged (Spec 2269), the shared views, the landing page's panel, the
  inbox's machine scope, and issues #2294, #2295, #2296.
- **Rule for "comes back":** a press of Track records how many of the request's answers the page was
  showing. The request is set aside while it has no more answers than that. Derived from insert-only
  rows, so the answer path is untouched; a repeated press is harmless by the primary key; and an
  answer that arrived just before the press is not hidden in the collapsed list.
- **Separate list on the wire** (`requests.tracked`, optional) rather than a flag inside `open`: every
  count already reads `open`, and #2295's Responding count will too, so none of them has to learn of
  tracking.
- **Found while reading:** mail held for the Machine Manager makes Tower tell its *senders*, falling
  back to the sender's workspace architect. An owner's press has no agent behind it, so `main` would be
  told of "a message you sent" that it did not. The Attention page's lines are left out of that notice.
- **Found while reading:** a message from the Attention page to machine scope would take the builder
  frame. It needs the `[USER via Attention tab]` frame, as to an architect.
- `afx send manager` refuses mail to a Machine Manager that is turned off. The issue says the press
  works and the message waits, so these lines are saved whatever its state.
