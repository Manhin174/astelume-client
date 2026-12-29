# Design System: Astelume Client — Optical Laboratory v3 (Light)

## 1. Visual Theme & Atmosphere

Astelume Client is a precision-engineered multi-platform AI workbench built on **Optical Laboratory v3 · Daylight Porcelain** with **Liquid Glass** floating chrome. The workspace feels like a sunlit optical studio and tactile porcelain desk: crisp `#F4F7FC` daylight canvas, opaque `#FFFFFF` ceramic panels for distraction-free reading and data scanning, and frosted liquid-glass surfaces reserved strictly for floating navigation rails, mobile bottom docks, and Quick Ask overlays.

- **Brand Emblem:** Symmetrical 4-point optical star prism (**P0 · Prism**) with a subtle centered light ray and delicate cool-cobalt/warm-amber refraction — clean geometric precision, zero neon glow.
- **Density:** Balanced Workbench (5/10) for chat and overview; Precision Inspector (7/10) for model plaza and one-click tool diff previews.
- **Surface Stratification:**
  - **L0 Canvas:** Clean Daylight Porcelain (`#F4F7FC`).
  - **L1 Primary Content:** Solid Pure Ceramic (`#FFFFFF`, `16px–20px` desktop radius / `24px` bento cards) for 100% WCAG AA/AAA text legibility.
  - **L2 Recessed Inset:** Soft Alabaster (`#EEF1F6`) for inputs, code blocks, table headers, and segmented control tracks.
  - **L3 Floating Chrome (Liquid Glass):** Translucent white glass (`rgba(255, 255, 255, 0.72)`, `backdrop-filter: blur(24px) saturate(195%)`, crisp `1px` specular white top rim `rgba(255, 255, 255, 0.92)`, whisper shadow `0 12px 34px rgba(24, 52, 86, 0.08)`) used exclusively for floating left navigation rails, floating pill tabs, Quick Ask palettes, and the mobile bottom dock.

## 2. Color Palette & Roles (Daylight Porcelain — Default Light Mode)

- **Porcelain Canvas** (`#F4F7FC`) — Primary window and app canvas background.
- **Pure Ceramic** (`#FFFFFF`) — Opaque primary workspace panels, bento cards, chat reading surface, and drawers.
- **Soft Alabaster Inset** (`#EEF1F6`) — Recessed form inputs, code blocks, table headers, and pill tracks.
- **Graphite Ink** (`#181B22`) — Primary text, headlines, and active monochrome icons.
- **Muted Slate** (`#5B6475`) — Secondary metadata, timestamps, inactive labels, and subtle captions.
- **Mist Hairline** (`#D8E1EE`) — Structural `1px` borders, dividers, and table hairlines.
- **Cobalt Optical** (`#1E63D5`) — Singular primary action accent for primary CTAs, active nav capsules, focus rings, and selected pills (Tinted Container: `#E6F0FF`, Container Ink: `#0E3B8C`, On-Action: `#FFFFFF`).
- **Laboratory Teal** (`#0D7A7A`) — Semantic verified / healthy / connected state exclusively (Container: `#E0F5F4`, Container Ink: `#094F4F`).
- **Porcelain Amber** (`#B45309`) — Semantic caution / untested / warning notice exclusively (Container: `#FEF3E2`, Container Ink: `#78350F`).
- **Signal Crimson** (`#B42328`) — Semantic error / revoked / destructive action exclusively.

## 3. Typography Rules

- **Brand Wordmark:** `Lora` (Medium `500`) exclusively for the `Astelume` logotype.
- **UI Sans-Serif:** `Geist` (`PingFang SC`, `MiSans`, `HarmonyOS Sans SC`, `Microsoft YaHei`) for all interface labels, navigation, headings, and chat prose.
- **Monospace (Mandatory for Data & Code):** `Geist Mono` (`Cascadia Code`, `Consolas`) with `tabular-nums` for all numeric figures, balances, token counts, pricing multipliers, latency metrics, API key prefixes, timestamps, config diffs, and code blocks.
- **Scale:** Page/View Title `20px–22px` semibold (`-0.02em`), Panel Heading `15px–16px` semibold, Chat Body `14px–15px` (`1.65` line height, `68ch` max measure), Metadata/Badges `12px–13px` medium.
- **Bans:** Never use `Inter` font. Never use serif fonts inside tables, forms, buttons, or dashboard metrics.

## 4. Component Stylings

- **Buttons:** Flat crisp geometry (`10px` radius, `36px` desktop / `44px` mobile height), zero outer glow. Primary uses solid `#1E63D5` with `#FFFFFF` text; secondary uses `#EEF1F6` with `#D8E1EE` hairline border; ghost uses subtle `#E6F0FF` hover tint.
- **Segmented Pill Controls:** Soft `#EEF1F6` track with pure `#FFFFFF` elevated active pill and crisp whisper shadow (for protocol tabs, estimator presets, theme toggles).
- **Chat Stream & Thinking Blocks (Agentic Linear Thread):** Model the chat workspace after modern developer agents (Codex / Claude Code / Antigravity) rather than left-right bubble chat apps. User prompts sit as restrained full-width `#EEF1F6` recessed prompt cards; assistant responses flow directly on `#FFFFFF` ceramic as crisp linear technical prose (`76ch–84ch`), interspersed with single-line collapsible `Thinking` / `Tool Call` / `Diff` accordions (`#EEF1F6` recessed with thin `#1E63D5` left indicator) and structured code frames with language header and copy button. Anchor a unified floating Command Composer at bottom center with inline `[Model ▾]` and optional dynamic `[Thinking Level: off / low / medium / high / xhigh / ultra / persistent ▾]` selectors; keep the right inspector drawer collapsed by default.
- **Model Plaza Cards & Cost Estimator:** Independent 2-column desktop cards (expanding one never stretches its neighbor) featuring group selector (`default` / `plus` / `vip`), preset pills (`短对话` / `长文档` / `代码任务`), tabular cost readout (`—` when ratio missing), standalone copy-ID button, and clean detail drawer trigger.
- **Floating Glass Mobile Dock:** Translucent frosted glass floating pill dock anchored above bottom safe area (`44px+` tap targets, 4–5 core items with tinted active capsule).

## 5. Layout Principles & Anti-Patterns

- **Desktop (`1440x900`):** Left floating glass icon rail (`64px`) + optional collapsible secondary sidebar (`248px`) + spacious `#FFFFFF` ceramic main workspace + optional right inspector (`320px`). Asymmetric split panels for One-Click Connect (left ~38% detected tool list, right ~62% config diff & action inspector).
- **Mobile (`390x844`):** Strict single-column collapse, zero horizontal overflow, clean minimal top bar (max 3 controls), `44px+` touch targets, floating glass bottom dock.
- **NEVER DO:** No AI purple/magenta neon glows; no pure black `#000000`; no `Inter` font; no emojis in chrome/nav/tables; no fabricated fake KPIs (`99.99% uptime`, `124ms avg`, `18.5k cycles`); no generic 3-equal-card marketing grids; no overlapping text.
