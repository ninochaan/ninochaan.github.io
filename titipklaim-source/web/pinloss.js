// PIN-loss / copied-QR recovery route (SISIR47, panel DO-FIRST
// sisir46 sol: "harden PIN-loss + QR-replay recovery paths").
// Before this, a recipient who forgot the PIN - or whose QR/link was
// copied - got only a generic wrong-PIN error or an already-claimed
// line, with no route out. This module is pure decision logic
// (browser + Node identical): given chain status, link mode, wrong
// attempts and what leaked, it names the ONE safe next step.
// Honesty rules baked in: the PIN is never in the link and this page
// cannot recover it; only the sender can resend it (separately) or
// reissue. v3 links (mode v) can be sender-cancelled + reissued with
// a new PIN; legacy links (mode t) cannot cancel, so the route is
// claim-now (if PIN still secret) or expiry auto-refund + reissue.
// Stop-guessing after 3 wrong PINs is guidance, not a lockout: the
// contract has no lockout (sisir43: legit claim still lands after
// 210 refused guesses), and a copied link alone cannot claim.

export const STOP_GUESSING_AFTER = 3;

const TEXT = {
  en: {
    title: "Forgot your PIN, or someone copied your QR?",
    forgotBtn: "I forgot my PIN",
    copiedBtn: "Someone copied my QR/link",
    routes: {
      "retry-then-ask": ["Try once more, slowly — check for swapped digits.",
        "Still wrong? Ask the sender to tell you the PIN again, separately from the link (a call or a different chat). The PIN is never inside the link, so this page cannot show or recover it."],
      "stop-guessing-ask-sender": ["Stop guessing — three wrong PINs usually means the PIN you remember is not this envelope's PIN.",
        "Ask the sender to resend the PIN separately. If they no longer have it, they can cancel this envelope and send a new one with a new PIN."],
      "stop-guessing-wait-expiry": ["Stop guessing — three wrong PINs usually means the PIN you remember is not this envelope's PIN.",
        "Ask the sender to resend the PIN separately. This older link cannot be cancelled; if the PIN is truly lost, the money auto-refunds to the sender at the deadline and they send a new envelope."],
      "copied-qr-pin-secret": ["A copied QR/link alone cannot claim — without the PIN it is just a picture. Claim now, before the deadline, and do not send the PIN to anyone.",
        "Tell the sender the QR was copied. If you cannot claim soon, ask them to cancel this envelope and reissue it with a new PIN."],
      "copied-qr-pin-secret-legacy": ["A copied QR/link alone cannot claim — without the PIN it is just a picture. Claim now, before the deadline, and do not send the PIN to anyone.",
        "Tell the sender the QR was copied. This older link cannot be cancelled, so claiming promptly is the protection."],
      "qr-and-pin-leaked-cancel": ["Urgent: whoever has both the link and the PIN can claim. Tell the sender NOW to cancel this envelope and reissue with a new PIN — or claim it yourself immediately, whichever happens first.",
        "Never send the QR/link and the PIN in the same message again."],
      "qr-and-pin-leaked-race": ["Urgent: whoever has both the link and the PIN can claim, and this older link cannot be cancelled. Claim it yourself immediately, before anyone else does.",
        "Never send the QR/link and the PIN in the same message again."],
      "already-claimed": ["This money has already been claimed. Do not keep entering the PIN here.",
        "If that was you on this device, restore your wallet above. If it was not you, tell the sender — only they can send a new envelope."],
      "ask-sender-reissue": ["This envelope is finished (refunded or cancelled) — the PIN no longer matters for it.",
        "Ask the sender to send a new envelope, with the PIN told separately from the link."],
      "expired-refund-reissue": ["The deadline has passed, so this envelope refunds to the sender — guessing the PIN cannot change that.",
        "Ask the sender to send a new envelope once the refund lands, PIN told separately."],
      "unknown-reload": ["This page could not confirm the claim on-chain, so no recovery step is safe yet.",
        "Check your connection and reload. Do not share the link or PIN with anyone while you wait."],
    },
  },
  id: {
    title: "Lupa PIN, atau QR kamu disalin orang?",
    forgotBtn: "Saya lupa PIN",
    copiedBtn: "QR/tautan saya disalin orang",
    routes: {
      "retry-then-ask": ["Coba sekali lagi, pelan-pelan — periksa angka yang tertukar.",
        "Masih salah? Minta pengirim menyebutkan PIN-nya lagi, terpisah dari tautan (telepon atau chat lain). PIN tidak pernah ada di dalam tautan, jadi halaman ini tidak bisa menampilkan atau memulihkannya."],
      "stop-guessing-ask-sender": ["Berhenti menebak — tiga kali PIN salah biasanya berarti PIN yang kamu ingat bukan PIN amplop ini.",
        "Minta pengirim mengirim ulang PIN secara terpisah. Kalau mereka juga tidak punya, mereka bisa membatalkan amplop ini dan mengirim yang baru dengan PIN baru."],
      "stop-guessing-wait-expiry": ["Berhenti menebak — tiga kali PIN salah biasanya berarti PIN yang kamu ingat bukan PIN amplop ini.",
        "Minta pengirim mengirim ulang PIN secara terpisah. Tautan lama ini tidak bisa dibatalkan; kalau PIN benar-benar hilang, uang otomatis kembali ke pengirim saat tenggat, lalu mereka mengirim amplop baru."],
      "copied-qr-pin-secret": ["QR/tautan yang disalin saja tidak bisa mengambil uang — tanpa PIN itu hanya gambar. Ambil sekarang, sebelum tenggat, dan jangan kirim PIN ke siapa pun.",
        "Beri tahu pengirim bahwa QR disalin. Kalau kamu belum bisa mengambil, minta mereka membatalkan amplop ini dan mengirim ulang dengan PIN baru."],
      "copied-qr-pin-secret-legacy": ["QR/tautan yang disalin saja tidak bisa mengambil uang — tanpa PIN itu hanya gambar. Ambil sekarang, sebelum tenggat, dan jangan kirim PIN ke siapa pun.",
        "Beri tahu pengirim bahwa QR disalin. Tautan lama ini tidak bisa dibatalkan, jadi mengambil secepatnya adalah perlindungannya."],
      "qr-and-pin-leaked-cancel": ["Mendesak: siapa pun yang punya tautan dan PIN bisa mengambil uangnya. Beri tahu pengirim SEKARANG untuk membatalkan amplop ini dan mengirim ulang dengan PIN baru — atau ambil sendiri segera, mana yang lebih dulu.",
        "Jangan pernah mengirim QR/tautan dan PIN dalam pesan yang sama lagi."],
      "qr-and-pin-leaked-race": ["Mendesak: siapa pun yang punya tautan dan PIN bisa mengambil uangnya, dan tautan lama ini tidak bisa dibatalkan. Ambil sendiri segera, sebelum orang lain.",
        "Jangan pernah mengirim QR/tautan dan PIN dalam pesan yang sama lagi."],
      "already-claimed": ["Uang ini sudah diambil. Jangan terus memasukkan PIN di sini.",
        "Kalau itu kamu di perangkat ini, pulihkan dompetmu di atas. Kalau bukan kamu, beri tahu pengirim — hanya mereka yang bisa mengirim amplop baru."],
      "ask-sender-reissue": ["Amplop ini sudah selesai (dikembalikan atau dibatalkan) — PIN tidak lagi berpengaruh untuk amplop ini.",
        "Minta pengirim mengirim amplop baru, dengan PIN disampaikan terpisah dari tautan."],
      "expired-refund-reissue": ["Tenggat sudah lewat, jadi amplop ini kembali ke pengirim — menebak PIN tidak mengubah itu.",
        "Minta pengirim mengirim amplop baru setelah pengembalian masuk, PIN disampaikan terpisah."],
      "unknown-reload": ["Halaman ini belum bisa memastikan klaim di chain, jadi belum ada langkah pemulihan yang aman.",
        "Periksa koneksi lalu muat ulang. Jangan bagikan tautan atau PIN ke siapa pun sambil menunggu."],
    },
  },
};

export function pinLossText(lang) {
  return TEXT[lang === "id" ? "id" : "en"];
}

// concern: "pin-lost" | "qr-copied"; pinAlsoLeaked only for qr-copied.
// Returns { route, steps(lang)->[...], stopGuessing, urgent,
// senderAction } - route ids are stable for tests/telemetry-free UI.
export function pinLossRoute({ status, mode, concern = "pin-lost",
  wrongAttempts = 0, ledgersLeft = null, pinAlsoLeaked = false } = {}) {
  const cancellable = mode === "v";
  let route, senderAction = null, urgent = false;
  if (status === "claimed") {
    route = "already-claimed"; senderAction = "reissue-if-not-recipient";
  } else if (status === "refunded" || status === "cancelled") {
    route = "ask-sender-reissue"; senderAction = "reissue";
  } else if (status !== "open") {
    route = "unknown-reload";
  } else if (ledgersLeft !== null && ledgersLeft <= 0) {
    route = "expired-refund-reissue"; senderAction = "reissue-after-refund";
  } else if (concern === "qr-copied" && pinAlsoLeaked) {
    urgent = true;
    route = cancellable ? "qr-and-pin-leaked-cancel" : "qr-and-pin-leaked-race";
    senderAction = cancellable ? "cancel-reissue-new-pin" : "none-claim-now";
  } else if (concern === "qr-copied") {
    route = cancellable ? "copied-qr-pin-secret"
      : "copied-qr-pin-secret-legacy";
    senderAction = cancellable ? "cancel-reissue-if-delayed" : "none-claim-now";
  } else if (wrongAttempts >= STOP_GUESSING_AFTER) {
    route = cancellable ? "stop-guessing-ask-sender"
      : "stop-guessing-wait-expiry";
    senderAction = cancellable ? "resend-pin-or-cancel-reissue"
      : "resend-pin-or-wait-expiry";
  } else {
    route = "retry-then-ask"; senderAction = "resend-pin-separately";
  }
  return { route, urgent, senderAction,
    stopGuessing: wrongAttempts >= STOP_GUESSING_AFTER ||
      status === "claimed",
    steps: (lang) => [...pinLossText(lang).routes[route]] };
}
