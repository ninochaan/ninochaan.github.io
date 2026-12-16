# Stallpoint — plateau autopsy for Hevy

Demo: https://ninochaan.github.io/stallpoint/

**Honest status: DEMO.** This static page runs on 12 labelled synthetic
case files — the badge on the page says "DEMO — synthetic data", and that
is the truth. The engine shown is the real engine; the athletes are not
real people.

What works here, today:

- The full autopsy on the synthetic case files (evidence, confidence,
  ruled-out causes, pre-registered next block).
- **Local CSV/JSON import** — bring your own Hevy export; it is parsed
  in your browser, on your device, and never uploaded anywhere.

What does **not** work here yet:

- **Live Hevy OAuth connect.** That needs a server holding the OAuth
  client secret; this static host has neither. The "Connect Hevy"
  button explains this on the page instead of pretending. No live
  read and no write-back have been verified through this page.

Nothing writes to Hevy from this demo. When live connect exists,
write-back will stay locked behind per-change approval ticks.
