---
version: alpha
name: TOKEN$HIT
description: "Irreverent, CT-native arcade look: cream wordmark with a neon green dollar on a near-black violet void. Monoton lockup, Orbitron HUD, Geist / Geist Mono UI, Noto Color Emoji icons."
omitted:
  - section: spacing
    reason: "No spacing scale recorded in the brand guide"
  - section: motion
    reason: "No motion tokens defined"
colors:
  canvas: "#0A0A0F"
  surface: "#12121A"
  surface-hover: "#1A1A2E"
  outline: "#2A2A3A"
  on-canvas: "#E4E4E7"
  wordmark: "#FFF8E7"
  wordmark-glow: "#F0C040"
  primary: "#39FF14"
  primary-dim: "#39FF1440"
  on-primary: "#000000"
  link: "#00D4FF"
  selection: "#B94DFF"
  hit: "#4ADE80"
  shit: "#F87171"
typography:
  brand-lockup:
    fontFamily: Monoton
    fontWeight: 400
  hud:
    fontFamily: Orbitron
    fontWeight: 700
  body-md:
    fontFamily: Geist
  data:
    fontFamily: Geist Mono
  led:
    fontFamily: DSEG7 Classic Mini
    fontWeight: 700
  emoji:
    fontFamily: Noto Color Emoji
rounded:
  xxl: 16px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
---

## Overview

TOKEN$HIT (tokenshit.com) is a neon arcade terminal on a dark void. Sources: tokenshit.com/brand and src/lib/brand.ts as recorded in taste-catalogue/likes/tokenshit.md and tokenshit-BRAND.md. Tagline: "Every token is shit until proven otherwise."

## Colors

- `canvas` #0A0A0F void; cards #12121A, hover #1A1A2E, borders #2A2A3A; body #E4E4E7.
- Wordmark: TOKEN and HIT in cream #FFF8E7 with gold glow #F0C040; the $ in neon #39FF14.
- `primary` neon #39FF14 is the $ and the primary CTA. Links neon blue #00D4FF; selection neon purple #B94DFF.
- Votes: HIT #4ADE80, SHIT #F87171.

## Typography

- **Monoton**: brand lockups, hero, 404, OG. Never stretch.
- **Orbitron** Bold: nav, menus, HUD, uppercase chips.
- **Geist** for UI body and **Geist Mono** for prices and mints. Note: brand.ts says Geist, but the loaded next/font files are Inter Regular/Bold mapped to the Geist variables; don't assume Vercel Geist glyphs.
- **DSEG7 Classic Mini Bold**: LED clocks and counters.
- **Noto Color Emoji**: every emoji icon, via .emoji / EmojiIcon. Not Lucide or Heroicons.

## Shapes

Cards are rounded-2xl (16px) with neon borders.

## Voice & Content Strategy

Irreverent, short, CT-native, with product links; HIT/SHIT as verbs. No hashtags on X, no corporate announce-speak. Prices as plain decimals ($0.0000373), never scientific notation. Ticker is $TOKENSHIT.

## Components

- `button-primary`: neon fill, black text, semibold.
- Wordmark: bare logo, no boxes on shares.
- X banners and social headers always include Noto Color Emoji icons plus neon/cream coin discs, never a bare wordmark-only field.

## Do's and Don'ts

- Do keep TOKEN/HIT cream and the $ neon green.
- Don't paint the wordmark green or the $ magenta.
- Don't use the Solana purple palette as primary.
- Don't put emoji in UI without the Noto Color Emoji stack.
