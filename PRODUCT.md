# Product

<!-- impeccable:product-schema 1 -->

> Written 2026-12-16 from the repository (SITE-SPEC.md, CLAUDE.md) and the owner's own messages during the full-site review. The owner asked not to be interviewed until the review is delivered, so facts marked *(inferred)* are inferences awaiting confirmation.

## Platform

web

## Users
- **Committee chairs and members** (male committees for male students, female committees for female students). They sit in an exam room for hours, almost always on a phone, holding it in one hand while listening to a student recite from memory. Their job: follow the drawn passage on the mushaf page, tap each error as it happens, end each position, review against the member's recording, and approve a final score. *(phone-first: observed; long sessions: inferred)*
- **The owner / admin** (one person, non-developer): registers students, runs fair random draws, watches committees live, approves and exports results, manages accounts. Uses a laptop and a phone.
- **Students** never use the app directly; their experience is the fairness, speed and calm of the exam the committee runs.

## Product Purpose
Run a Quran memorization competition end to end — registration, provably fair random draw of exam positions, live electronic grading by committees, approval and export — plus "Diwan al-Huffaz", a multi-stage certification track (stages 1–3 of ten parts each, then a final whole-Quran stage), where female students advance stage by stage. Success: every student is examined fairly and quickly, no score is lost or disputed, and the owner can run a whole cycle without a developer.

## Positioning
Built for this association's exact rules (error weights, 75 / 85 / 90 pass marks, two-change limit, gender-separated committees, stage credit rules) and its mushaf page layout; positions are drawn per line from the real 604-page mushaf and verifiable by a draw code.

## Operating Context
Exam days with many committees in parallel; weak mosque/centre Wi-Fi is common *(inferred)*; Arabic RTL only; the Quran text and page images must be shown with full respect and legibility; the owner reviews results after the cycle and gives ungraded students 0.

## Capabilities and Constraints
- Static HTML/CSS/vanilla JS on GitHub Pages; no build step, no framework, vendored libraries (works offline). Supabase backend; all authorization in the database.
- Cloud mode and a local single-device mode share the UI.
- Terminology: المسابقة السنوية، ديوان الحفاظ، اللجنة، رئيس اللجنة، عضو اللجنة، الموضع، تغيير الموضع، السحب، الجولة، المرحلة/الاختبار الأول…النهائي، سبق.
- Owner decisions are recorded in CLAUDE.md §10.

## Brand Commitments
- Name and logo of the association (جمعية المحافظة على القرآن الكريم — فرع الكورة) and the Diwan app logo/icons in `assets/`.
- Owner's stated wish: a modern, dynamic, animated, illustrated, truly mobile-native experience instead of the current "classic" one.

## Evidence on Hand
The mushaf page rendered as text (`vendor/quran-madina-html`), Quran text data, real association and Diwan logos. No testimonials or statistics may be invented.

## Product Principles
1. The recitation comes first: nothing on screen may compete with the mushaf page or slow the committee's tap.
2. Fair and verifiable over clever: every draw, change and score must be explainable.
3. Never lose a score: offline, double taps, two devices and closed tabs must all be safe and visible.
4. One-hand phone use is the primary case; desktop is the extension.
5. Respect: Quran text is never decorated, cropped for style or animated.

## Accessibility & Inclusion
WCAG 2.2 AA; Arabic RTL reading order; older committee members *(inferred)* need large targets and high contrast; respect `prefers-reduced-motion`.
