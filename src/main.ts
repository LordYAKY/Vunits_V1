import * as THREE from 'three';
import {
  Application,
  Assets,
  CanvasSource,
  Container,
  defaultFilterVert,
  extensions,
  Filter,
  ImageSource,
  Rectangle,
  Texture,
  Ticker
} from 'pixi.js';
import {
  fetchPakCatalog,
  MountedPakModel,
  mountPakForSlot,
  PakCatalog,
  prefetchPakBuffer,
  registerLive2DPakMiddleware
} from './pakLoader';
import { attachFastCubismRenderer, FastCubismController } from './fastCubismRenderer';
import {
  encodeAssetPath,
  ExpressionCategory,
  ManifestModelEntry,
  MaterialTheme,
  resolveCleanExpressionLabel,
  ScheduleItem,
  SITE_CONFIG,
  SiteConfig,
  SiteMode,
  TalentProfile
} from './site.config';

type ResolvedPhase = 'predebut' | 'live';
type AgencyLayer = 'hub' | 'talent';
type DuoProfileView = 'shared' | 'member';

const PREVIEW_FALLBACK_DEBUT_MS = Date.now() + 14 * 86400000;

function resolveInitialPhase(): ResolvedPhase {
  if (SITE_CONFIG.phase === 'auto') {
    const targetMs = Date.parse(SITE_CONFIG.debutTimestamp);
    return Number.isFinite(targetMs) && Date.now() < targetMs ? 'predebut' : 'live';
  }
  return SITE_CONFIG.phase;
}

const SECTION_STEP_Y = 4.2;

// Adaptive viewport & performance tier (keeps desktop high-end identical while locking 60fps on mid/mobile)
function isPortraitViewport(): boolean {
  return window.innerWidth <= 860 || window.innerHeight > window.innerWidth * 1.08;
}
const isTouchPrimary =
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0);
const isAppleMobile =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const hwCores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
const devMem = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory || 8 : 8;
// iOS Safari caps navigator.hardwareConcurrency at 4 (and hides deviceMemory) for anti-fingerprinting even on iPhone 15/16 Pro;
// never falsely classify Apple mobile devices as ultra-low-end!
const isUltraLowEndMobile = !isAppleMobile && (hwCores <= 4 || devMem <= 4);
const isLowPowerDevice = isTouchPrimary || isUltraLowEndMobile || isPortraitViewport();
let isPortrait = isPortraitViewport();
let adaptiveQuality = isPortrait ? 0.1 : isLowPowerDevice ? 0.4 : 1.0;

// ============================================================================
// 0. CINEMATIC MODAL CSS, FONTS & FRAMELESS TOP-LEFT DOCK + CREATOR NOTCH
// ============================================================================
// All Google Fonts (Barlow, Barlow Condensed, M PLUS 1, Zen Kaku Gothic New) are pre-merged in index.html.

const modalFxStyle = document.createElement('style');
modalFxStyle.textContent = `
  #video-modal {
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    padding: 32px !important;
    opacity: 0;
    pointer-events: none;
    background: radial-gradient(circle at 50% 46%, rgba(18, 19, 28, 0.84), rgba(6, 6, 10, 0.96)) !important;
    backdrop-filter: blur(28px) saturate(1.1) !important;
    transition: opacity 0.34s cubic-bezier(0.16, 1, 0.3, 1);
  }
  #video-modal[hidden] {
    opacity: 0;
    pointer-events: none;
    visibility: hidden;
  }
  #video-modal.is-open {
    opacity: 1;
    pointer-events: auto;
    visibility: visible;
  }
  #video-modal > div,
  #video-modal .video-shell {
    position: relative;
    width: min(980px, 90vw) !important;
    margin: 0 auto !important;
    transform: translateY(18px) scale(0.96);
    opacity: 0;
    transition: transform 0.42s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.34s ease;
  }
  #video-modal.is-open > div,
  #video-modal.is-open .video-shell {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
  #video-frame {
    position: relative;
    width: 100% !important;
    aspect-ratio: 16 / 9;
    overflow: hidden;
    border: 1px solid rgba(200, 196, 212, 0.16) !important;
    box-shadow: 0 36px 110px rgba(0, 0, 0, 0.90), inset 0 1px 0 rgba(242, 240, 236, 0.08) !important;
    background: radial-gradient(circle at 50% 44%, rgba(123, 130, 158, 0.14), rgba(8, 8, 13, 0.98) 72%) !important;
  }
  #video-frame iframe,
  #video-frame video {
    width: 100%;
    height: 100%;
    border: none;
    display: block;
    background: #060609;
  }
  #video-title {
    font-family: "Barlow Condensed", sans-serif !important;
    font-size: 20px !important;
    font-weight: 800 !important;
    letter-spacing: 0.16em !important;
    color: #f2f0ec !important;
  }
  #video-close {
    font-family: "Barlow Condensed", sans-serif !important;
    font-size: 17px !important;
    font-weight: 800 !important;
    letter-spacing: 0.18em !important;
    color: rgba(242, 240, 236, 0.62) !important;
    border: none !important;
    padding: 6px 10px !important;
    background: transparent !important;
    cursor: pointer !important;
    transition: color 0.22s ease !important;
  }
  #video-close:hover {
    color: #f2f0ec !important;
  }
  .video-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    width: 100%;
    height: 100%;
    min-height: 360px;
    text-align: center;
    padding: 40px;
    font-family: "Barlow Condensed", sans-serif;
    color: #f2f0ec;
  }
  .video-placeholder-title {
    font-size: 56px;
    font-weight: 800;
    letter-spacing: 0.14em;
    line-height: 1;
    color: #f2f0ec;
  }
  .video-placeholder-sub {
    font-family: "Barlow Condensed", sans-serif;
    font-size: 16px;
    font-weight: 700;
    color: rgba(200, 196, 212, 0.56);
    letter-spacing: 0.26em;
    text-transform: uppercase;
  }
  /* Resolution-invariant HUD layout tokens calibrated 1:1 to 1920x1080 across 720p -> 4K */
  #top-left-dock {
    position: fixed;
    bottom: clamp(14px, 2.05vh, 42px);
    left: clamp(22px, 1.77vw, 68px);
    z-index: 24;
    display: inline-flex;
    align-items: center;
    gap: clamp(12px, 1.0vw, 28px);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.4s ease;
  }
  #top-left-dock.is-visible {
    opacity: 1;
    pointer-events: auto;
  }
  #top-left-dock[hidden],
  #top-left-dock #phase-toggle[hidden],
  #top-left-dock #mode-toggle[hidden],
  #top-left-dock #echo-toggle[hidden] {
    display: none !important;
  }
  #top-left-dock #phase-toggle,
  #top-left-dock #mode-toggle,
  #top-left-dock #echo-toggle {
    position: static !important;
    inset: auto !important;
    margin: 0 !important;
    padding: 2px 0 !important;
    border: none !important;
    border-radius: 0 !important;
    background: transparent !important;
    box-shadow: none !important;
    font-family: "Barlow", sans-serif !important;
    font-size: clamp(11px, 1.2vh, 22px) !important;
    font-weight: 500 !important;
    letter-spacing: 0.03em !important;
    text-transform: none !important;
    color: rgba(242, 240, 236, 0.42) !important;
    cursor: pointer;
    opacity: 1 !important;
    transition: color 0.18s ease;
  }
  #top-left-dock #phase-toggle:hover,
  #top-left-dock #mode-toggle:hover,
  #top-left-dock #echo-toggle:hover {
    background: transparent !important;
    border: none !important;
    color: rgba(242, 240, 236, 0.90) !important;
    text-shadow: none !important;
  }
  /* Top-Left Unified Single Credit Link + Faint Demo Notice */
  #creator-notch {
    position: fixed;
    top: clamp(16px, 2.22vh, 48px);
    left: clamp(22px, 1.77vw, 68px);
    z-index: 24;
    display: inline-flex;
    align-items: baseline;
    gap: clamp(16px, 1.35vw, 36px);
    padding: 4px 0;
    background: transparent;
    opacity: 0;
    transform: translateY(-6px);
    pointer-events: none;
    transition: opacity 0.55s ease, transform 0.55s cubic-bezier(0.16, 1, 0.3, 1);
  }
  #creator-notch.is-visible {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }
  #creator-notch[hidden] {
    display: none !important;
  }
  .cn-inline {
    display: inline-flex;
    align-items: baseline;
    gap: clamp(5px, 0.38vw, 10px);
    text-decoration: none;
    cursor: pointer;
    font-family: "Barlow Condensed", sans-serif;
    font-size: clamp(13px, 1.58vh, 32px);
    font-weight: 800;
    letter-spacing: 0.15em;
    line-height: 1;
    text-transform: uppercase;
  }
  .cm-prefix {
    font-weight: 700;
    color: rgba(242, 240, 236, 0.46);
    transition: color 0.22s ease;
  }
  .cm-first {
    color: rgba(242, 240, 236, 0.90);
    transition: color 0.22s ease;
  }
  .cm-last {
    color: #c8c4d4;
    transition: color 0.22s ease;
  }
  .cn-cta-label {
    margin-left: clamp(10px, 0.85vw, 24px);
    color: rgba(242, 240, 236, 0.64);
    transition: color 0.22s ease;
  }
  .cn-inline:hover .cm-prefix {
    color: rgba(242, 240, 236, 0.78);
  }
  .cn-inline:hover .cm-first,
  .cn-inline:hover .cm-last,
  .cn-inline:hover .cn-cta-label {
    color: #f2f0ec;
  }
  .cn-demo-note {
    font-family: "Barlow", sans-serif;
    font-size: clamp(10px, 1.12vh, 20px);
    font-weight: 500;
    letter-spacing: 0.02em;
    color: rgba(242, 240, 236, 0.28);
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
  }
  .cn-demo-note[hidden] {
    display: none !important;
  }
  #top-right-nav {
    position: fixed;
    top: clamp(16px, 2.22vh, 48px);
    right: clamp(22px, 1.77vw, 68px);
    z-index: 24;
    display: inline-flex;
    align-items: center;
    gap: clamp(14px, 1.15vw, 34px);
    opacity: 0;
    transform: translateY(-6px);
    pointer-events: none;
    transition: opacity 0.55s ease, transform 0.55s cubic-bezier(0.16, 1, 0.3, 1);
  }
  #top-right-nav.is-visible {
    opacity: 1;
    transform: translateY(0);
    pointer-events: auto;
  }
  #top-right-nav button {
    padding: 4px 0;
    margin: 0;
    border: none;
    background: transparent;
    font-family: "Barlow Condensed", sans-serif;
    font-size: clamp(13px, 1.66vh, 34px);
    font-weight: 800;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: rgba(244, 239, 230, 0.50);
    cursor: pointer;
    transition: color 0.22s ease, text-shadow 0.25s ease;
  }
  #top-right-nav button:hover {
    color: #f2f0ec;
    text-shadow: 0 0 12px rgba(200, 196, 212, 0.38);
  }
  #top-right-nav button.is-active {
    color: #f2f0ec;
    text-shadow: 0 0 14px rgba(200, 196, 212, 0.45);
  }
  #top-right-nav button.is-back {
    color: rgba(196, 58, 62, 0.92);
  }
  #top-right-nav button.is-back:hover {
    color: #f4efe6;
  }
  #mode-fade-veil {
    position: fixed;
    inset: 0;
    z-index: 999;
    background: #060609;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.24s ease;
  }
  #mode-fade-veil.is-active {
    opacity: 1;
    pointer-events: auto;
  }
  @keyframes dnTapeScroll {
    from { transform: translate3d(0, 0, 0); }
    to { transform: translate3d(-50%, 0, 0); }
  }
  @keyframes dnTapeScrollRev {
    from { transform: translate3d(-50%, 0, 0); }
    to { transform: translate3d(0, 0, 0); }
  }
  @keyframes dnFloatA {
    0%, 100% { transform: translateY(0px) rotate(-18deg); }
    50% { transform: translateY(-2.5px) rotate(-16.5deg); }
  }
  @keyframes dnFloatB {
    0%, 100% { transform: translateY(0px) rotate(14deg); }
    50% { transform: translateY(2.5px) rotate(15.5deg); }
  }
  @keyframes dnFloatC {
    0%, 100% { transform: translateY(0px) rotate(-11deg); }
    50% { transform: translateY(-2px) rotate(-9.5deg); }
  }
  @keyframes dnAuraPulse {
    0%, 100% { opacity: 0.72; }
    50% { opacity: 1.0; }
  }
  #duo-notch {
    position: fixed;
    top: clamp(54px, 7.0vh, 148px);
    right: clamp(22px, 1.77vw, 68px);
    z-index: 24;
    display: flex;
    flex-direction: column;
    gap: clamp(10px, 1.45vh, 28px);
    background: transparent;
    opacity: 0;
    transform: translateX(12px);
    pointer-events: none;
    transition: opacity 0.5s ease, transform 0.5s cubic-bezier(0.16, 1, 0.3, 1);
  }
  #duo-notch.is-visible {
    opacity: 1;
    transform: translateX(0);
    pointer-events: auto;
  }
  #duo-notch[hidden] {
    display: none !important;
  }
  #agency-roster-bar {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 24;
    display: inline-flex;
    align-items: center;
    gap: 14px;
    background: transparent;
    opacity: 0;
    pointer-events: none;
    will-change: transform, opacity;
  }
  #agency-roster-bar[hidden] {
    display: none !important;
  }
  .ag-pager-btn {
    width: 30px;
    height: 72px;
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0.62;
    transition: opacity 0.22s ease, transform 0.22s ease, filter 0.22s ease;
  }
  .ag-pager-btn:hover {
    opacity: 1;
    transform: scale(1.08);
    filter: drop-shadow(0 0 10px rgba(200, 196, 212, 0.52));
  }
  .ag-pager-btn svg {
    width: 18px;
    height: 36px;
    fill: none;
    stroke: #c8c4d4;
    stroke-width: 2;
    stroke-linecap: square;
  }
  .dn-card {
    position: relative;
    width: clamp(72px, 10.0vh, 210px);
    height: clamp(86px, 12.0vh, 252px);
    padding: 0;
    border: none;
    background: transparent;
    cursor: pointer;
    opacity: 0.54;
    transform: translate3d(0, 0, 0);
    filter: drop-shadow(0 10px 22px rgba(0, 0, 0, 0.55));
    transition: opacity 0.30s ease, transform 0.34s cubic-bezier(0.16, 1, 0.3, 1), filter 0.30s ease;
  }
  #agency-roster-bar .dn-card {
    width: clamp(64px, 9.0vh, 192px);
    height: clamp(76px, 10.7vh, 228px);
  }
  .dn-card:hover {
    opacity: 0.94;
    transform: translate3d(-4px, 0, 0);
    filter: drop-shadow(0 0 14px rgba(200, 196, 212, 0.28)) drop-shadow(0 12px 24px rgba(0, 0, 0, 0.65));
  }
  #agency-roster-bar .dn-card:hover {
    transform: translate3d(0, -3px, 0);
  }
  .dn-card.is-active {
    opacity: 1;
    cursor: default;
    transform: translate3d(-7px, 0, 0);
    filter: drop-shadow(0 0 20px rgba(200, 196, 212, 0.38)) drop-shadow(0 14px 28px rgba(0, 0, 0, 0.72));
  }
  #agency-roster-bar .dn-card.is-active {
    transform: translate3d(0, -5px, 0);
  }
  @keyframes pillRimSpin {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
  }
  #top-right-nav .nav-pill-glider,
  #top-right-nav .nav-rim-clip,
  #top-right-nav .nav-glass-fill {
    display: none;
  }
  #mobile-stage-deck,
  #mobile-talent-drawer {
    display: none;
  }
  @media (max-width: 860px), (max-aspect-ratio: 10/11) {
    #video-modal {
      padding: 16px !important;
    }
    #video-modal > div,
    #video-modal .video-shell {
      width: 100% !important;
      max-width: 540px !important;
      gap: 12px !important;
    }
    #video-modal .video-top {
      padding: 0 2px;
    }
    #video-title {
      font-size: 18px !important;
      letter-spacing: 0.14em !important;
    }
    #video-close {
      min-height: 40px !important;
      padding: 8px 14px !important;
      font-size: 14px !important;
      border: 1px solid rgba(242, 240, 236, 0.16) !important;
      border-radius: 999px !important;
      background: rgba(20, 20, 30, 0.72) !important;
      color: #f2f0ec !important;
    }
    #video-frame {
      border-radius: 16px !important;
      border: 1px solid rgba(242, 240, 236, 0.15) !important;
      box-shadow: 0 20px 54px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
    }
    .video-placeholder {
      min-height: 0 !important;
      padding: 20px 16px !important;
      gap: 8px !important;
    }
    .video-placeholder-title {
      font-size: clamp(26px, 7.5vw, 38px) !important;
      letter-spacing: 0.12em !important;
    }
    .video-placeholder-sub {
      font-size: 12px !important;
      letter-spacing: 0.24em !important;
    }
    #creator-notch {
      top: max(10px, env(safe-area-inset-top));
      left: 14px;
      right: 14px;
      width: auto;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      padding: 2px 0;
    }
    .cn-inline {
      width: 100%;
      justify-content: space-between;
      font-size: clamp(10px, 2.75vw, 12px);
      letter-spacing: 0.09em;
      gap: 4px;
      white-space: nowrap;
    }
    .cn-cta-label {
      margin-left: auto;
      padding-left: 8px;
    }
    .cn-demo-note {
      display: none !important;
    }
    #top-left-dock {
      top: max(30px, calc(env(safe-area-inset-top) + 22px));
      left: 14px;
      right: auto;
      bottom: auto;
      gap: 12px;
    }
    #top-left-dock #phase-toggle,
    #top-left-dock #mode-toggle {
      font-size: 10.5px !important;
      color: rgba(242, 240, 236, 0.50) !important;
    }
    /* Tactile Obsidian Liquid-Glass Bottom Pill Dock (100% GPU Compositor-Thread Rim, Zero backdrop-filter WebGL Readback!) */
    #top-right-nav {
      --nav-acc-a: #c8c4d4;
      --nav-acc-b: #7b829e;
      top: auto;
      bottom: max(14px, env(safe-area-inset-bottom));
      left: 50%;
      right: auto;
      transform: translate3d(-50%, 10px, 0);
      gap: 4px;
      padding: 6px 8px;
      min-height: 54px;
      max-width: calc(100vw - 20px);
      border-radius: 999px;
      background: rgba(8, 8, 13, 0.96);
      border: 1px solid rgba(242, 240, 236, 0.14);
      box-shadow:
        0 14px 32px rgba(0, 0, 0, 0.72),
        inset 0 1px 0 rgba(255, 255, 255, 0.22);
      white-space: nowrap;
      isolation: isolate;
      contain: layout paint;
    }
    /* GPU-Composited Rotating Specular Rim (transform: rotate() only — zero @property main-thread repaints!) */
    #top-right-nav .nav-rim-clip {
      display: block;
      position: absolute;
      inset: -1px;
      border-radius: inherit;
      overflow: hidden;
      pointer-events: none;
      z-index: 0;
    }
    #top-right-nav .nav-rim-clip::before {
      content: "";
      position: absolute;
      width: 440px;
      height: 440px;
      left: 50%;
      top: 50%;
      margin: -220px 0 0 -220px;
      background: conic-gradient(
        transparent 0deg,
        transparent 215deg,
        var(--nav-acc-b) 252deg,
        var(--nav-acc-a) 285deg,
        rgba(255, 255, 255, 0.88) 302deg,
        var(--nav-acc-a) 320deg,
        transparent 356deg
      );
      opacity: 0.78;
      will-change: transform;
      animation: pillRimSpin 7.5s linear infinite;
    }
    /* Inner Smoked Obsidian Dome Masking Rim Center + Meniscus Sheen */
    #top-right-nav .nav-glass-fill {
      display: block;
      position: absolute;
      inset: 1.4px;
      border-radius: inherit;
      background:
        radial-gradient(120% 170% at 50% -42%, rgba(255, 255, 255, 0.14), transparent 58%),
        linear-gradient(180deg, rgba(20, 20, 31, 0.97) 0%, rgba(8, 8, 14, 0.99) 100%);
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.20),
        inset 0 -1px 0 rgba(0, 0, 0, 0.45);
      pointer-events: none;
      z-index: 0;
    }
    #top-right-nav.is-visible {
      transform: translate3d(-50%, 0, 0);
    }
    #top-right-nav .nav-pill-glider {
      display: block;
      position: absolute;
      top: 6px;
      left: 0;
      height: calc(100% - 12px);
      border-radius: 999px;
      background:
        radial-gradient(90% 120% at 50% 0%, rgba(255, 255, 255, 0.20), transparent 65%),
        linear-gradient(180deg, rgba(242, 240, 236, 0.15) 0%, rgba(200, 196, 212, 0.05) 100%);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow:
        0 4px 16px rgba(0, 0, 0, 0.36),
        inset 0 1px 0 rgba(255, 255, 255, 0.24),
        0 0 18px color-mix(in srgb, var(--nav-acc-a) 28%, transparent);
      pointer-events: none;
      z-index: 1;
      opacity: 0;
      transition:
        transform 0.42s cubic-bezier(0.22, 1, 0.36, 1),
        width 0.42s cubic-bezier(0.22, 1, 0.36, 1),
        opacity 0.22s ease;
    }
    #top-right-nav button {
      position: relative;
      z-index: 2;
      min-height: 42px;
      padding: 0 clamp(9px, 2.8vw, 15px);
      font-size: clamp(12px, 3.3vw, 14.5px);
      letter-spacing: 0.12em;
      color: rgba(244, 239, 230, 0.56);
      border-radius: 999px;
      -webkit-tap-highlight-color: transparent;
      transition: color 0.22s ease, transform 0.14s ease, text-shadow 0.25s ease;
    }
    #top-right-nav.is-compact-5 button {
      padding: 0 clamp(8px, 2.4vw, 13px);
      font-size: clamp(12px, 3.1vw, 14px);
      letter-spacing: 0.11em;
    }
    #top-right-nav button:active {
      transform: scale(0.95);
    }
    #top-right-nav button.is-active {
      color: #ffffff;
      text-shadow: 0 0 14px color-mix(in srgb, var(--nav-acc-a) 68%, rgba(255, 255, 255, 0.5));
    }
    #duo-notch {
      top: max(54px, calc(env(safe-area-inset-top) + 46px));
      right: 12px;
      flex-direction: row;
      gap: 8px;
      touch-action: manipulation;
    }
    .dn-card,
    #agency-roster-bar .dn-card {
      width: 54px;
      height: 64px;
      filter: none !important;
      -webkit-tap-highlight-color: transparent;
      touch-action: manipulation;
      transition: opacity 0.18s ease, transform 0.16s ease;
    }
    .dn-card:hover,
    .dn-card.is-active {
      transform: translate3d(0, -2px, 0);
      filter: none !important;
    }
    .dn-card:active {
      transform: scale(0.92) !important;
    }
    #agency-roster-bar {
      display: none !important;
    }
    /* Collapsible Left-Edge Phone Agency Talent Slider Drawer (Slides Back Inside on Pick) */
    @keyframes mtdEdgePulse {
      0%, 100% { opacity: 0.48; transform: scaleY(0.84); }
      50% { opacity: 0.96; transform: scaleY(1.0); }
    }
    #mobile-talent-drawer {
      --m-acc-a: #c8c4d4;
      --m-acc-b: #7b829e;
      display: flex;
      align-items: flex-start;
      position: fixed;
      left: 0;
      top: max(76px, calc(env(safe-area-inset-top) + 68px));
      z-index: 26;
      pointer-events: none;
      opacity: 0;
      transform: translate3d(-100%, 0, 0);
      transition: opacity 0.24s ease, transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
      will-change: transform, opacity;
      touch-action: manipulation;
    }
    #mobile-talent-drawer.is-available {
      opacity: 1;
      transform: translate3d(calc(-100% + 34px), 0, 0);
    }
    #mobile-talent-drawer.is-available.is-open {
      transform: translate3d(0, 0, 0);
    }
    .mtd-rail {
      width: 92px;
      max-height: min(54dvh, 420px);
      padding: 10px 8px;
      display: flex;
      flex-direction: column;
      gap: 9px;
      overflow-y: auto;
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
      pointer-events: auto;
      background:
        radial-gradient(120% 90% at 100% 0%, color-mix(in srgb, var(--m-acc-a) 14%, transparent), transparent 64%),
        linear-gradient(180deg, rgba(16, 16, 25, 0.96) 0%, rgba(7, 7, 12, 0.98) 100%);
      border: 1px solid rgba(242, 240, 236, 0.14);
      border-left: none;
      border-radius: 0 0 14px 0;
      box-shadow: 10px 14px 32px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.12);
    }
    .mtd-rail::-webkit-scrollbar {
      display: none;
    }
    .mtd-item {
      position: relative;
      width: 100%;
      padding: 4px 4px 5px;
      border: 1px solid rgba(242, 240, 236, 0.10);
      border-radius: 9px;
      background: rgba(242, 240, 236, 0.03);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      color: rgba(242, 240, 236, 0.72);
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.14s ease, border-color 0.2s ease, background 0.2s ease, color 0.2s ease;
    }
    .mtd-item:active {
      transform: scale(0.94);
    }
    .mtd-item.is-active {
      border-color: var(--m-acc-a);
      background: linear-gradient(180deg, color-mix(in srgb, var(--m-acc-a) 22%, rgba(20, 20, 32, 0.9)), rgba(10, 10, 16, 0.95));
      color: #ffffff;
    }
    .mtd-thumb {
      width: 62px;
      height: 62px;
      border-radius: 6px;
      overflow: hidden;
      background: radial-gradient(circle at 50% 35%, rgba(30, 26, 42, 0.9), rgba(8, 8, 13, 0.98));
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
      clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
    }
    .mtd-thumb img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: 50% 22%;
      display: block;
      pointer-events: none;
    }
    #mobile-talent-drawer.is-predebut .mtd-thumb img {
      display: none !important;
      opacity: 0 !important;
    }
    .mtd-seal-emblem {
      width: 24px;
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: rgba(208, 72, 76, 0.72);
    }
    .mtd-seal-emblem svg {
      width: 100%;
      height: 100%;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    #mobile-talent-drawer.is-predebut .mtd-thumb {
      background: #050508;
      box-shadow: inset 0 0 0 1px rgba(208, 72, 76, 0.28);
    }
    .mtd-kanji {
      font-family: "M PLUS 1", "Zen Kaku Gothic New", sans-serif;
      font-size: 22px;
      font-weight: 800;
      color: var(--m-acc-a);
    }
    .mtd-name {
      width: 100%;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.11em;
      text-transform: uppercase;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    /* Far-Left Pull Tab Notch with Obsidian Glass & Luminous Accent Rim Shader */
    .mtd-tab {
      position: relative;
      width: 34px;
      padding: 13px 0 11px;
      border: 1px solid rgba(242, 240, 236, 0.16);
      border-left: none;
      border-radius: 0 12px 12px 0;
      background:
        radial-gradient(140% 100% at 100% 18%, color-mix(in srgb, var(--m-acc-a) 22%, transparent), transparent 64%),
        linear-gradient(165deg, rgba(22, 22, 34, 0.97) 0%, rgba(8, 8, 14, 0.99) 100%);
      box-shadow:
        6px 10px 24px rgba(0, 0, 0, 0.68),
        inset 0 1px 0 rgba(255, 255, 255, 0.22),
        inset -1px 0 0 rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 7px;
      cursor: pointer;
      pointer-events: auto;
      color: #f4efe6;
      overflow: hidden;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.14s ease, border-color 0.22s ease;
    }
    .mtd-tab:active {
      transform: scale(0.95);
    }
    /* Subtle GPU-Composited Luminous Specular Edge Shader on the Tab */
    .mtd-tab::before {
      content: "";
      position: absolute;
      right: 0;
      top: 10%;
      bottom: 10%;
      width: 2px;
      border-radius: 2px;
      background: linear-gradient(180deg, transparent 0%, var(--m-acc-b) 24%, #ffffff 50%, var(--m-acc-a) 76%, transparent 100%);
      will-change: transform, opacity;
      animation: mtdEdgePulse 3.2s ease-in-out infinite;
    }
    .mtd-tab-label {
      writing-mode: vertical-rl;
      transform: rotate(180deg);
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.22em;
      text-transform: uppercase;
      line-height: 1;
      color: #f4efe6;
      text-shadow: 0 0 10px color-mix(in srgb, var(--m-acc-a) 55%, transparent);
    }
    .mtd-tab-chevron {
      width: 11px;
      height: 11px;
      stroke: var(--m-acc-a);
      stroke-width: 2.2;
      fill: none;
      stroke-linecap: round;
      stroke-linejoin: round;
      transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
    }
    #mobile-talent-drawer.is-open .mtd-tab-chevron {
      transform: rotate(180deg);
    }
    .ag-pager-btn {
      width: 28px;
      height: 58px;
      -webkit-tap-highlight-color: transparent;
    }
    #webgl-canvas,
    #live2d-canvas {
      transform: translateZ(0);
    }
    /* Smooth Non-Abrupt Model Summon Fade on Phones */
    #live2d-canvas {
      transition: opacity 0.36s cubic-bezier(0.16, 1, 0.3, 1);
    }
    /* Frameless Editorial Phone Stage Deck (Zero Pill-Box Soup, Zero Heavy Blur Readback, Desktop Untouched) */
    #mobile-stage-deck {
      --m-acc-a: #c8c4d4;
      --m-acc-b: #7b829e;
      display: flex;
      flex-direction: column;
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 20;
      max-height: min(67dvh, 595px);
      padding: 40px 20px max(82px, calc(env(safe-area-inset-bottom) + 78px));
      border: none;
      border-radius: 0;
      background: linear-gradient(
        180deg,
        rgba(6, 6, 10, 0) 0%,
        rgba(6, 6, 10, 0.49) 14%,
        rgba(6, 6, 10, 0.80) 36%,
        rgba(6, 6, 10, 0.91) 100%
      );
      color: #f2f0ec;
      opacity: 0;
      transform: translate3d(0, 10px, 0);
      pointer-events: none;
      transition: opacity 0.32s ease, transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
      overflow: hidden;
    }
    #mobile-stage-deck.is-visible {
      opacity: 1;
      transform: translate3d(0, 0, 0);
      pointer-events: auto;
    }
    #mobile-stage-deck.is-compact-form {
      max-height: min(53dvh, 440px);
      padding-top: 30px;
    }
    #mobile-stage-deck.is-compact-deck:not(.is-hub-full) {
      max-height: min(54dvh, 470px);
      padding-top: 30px;
    }
    /* Agency Hub stages without a Live2D model (Overview, Broadcast, Official) fill top cleanly while fading seamlessly into the silk shader */
    #mobile-stage-deck.is-hub-full {
      top: max(62px, calc(env(safe-area-inset-top) + 54px));
      bottom: 0;
      max-height: none;
      padding-top: 20px;
      background: linear-gradient(
        180deg,
        rgba(6, 6, 10, 0) 0%,
        rgba(6, 6, 10, 0.14) 22%,
        rgba(6, 6, 10, 0.50) 56%,
        rgba(6, 6, 10, 0.80) 86%,
        rgba(6, 6, 10, 0.90) 100%
      );
    }
    /* Bold Sculpted 2.5D Architectural Agency Masthead (Phone Only — GPU Compositor-Friendly, Zero AI Slop) */
    .m-agency-masthead {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      padding: 6px 0 12px;
      margin-bottom: 4px;
      flex: 0 0 auto;
    }
    .m-agency-25d {
      position: relative;
      display: inline-block;
      margin: 6px 0 8px;
    }
    .m-agency-slab {
      position: relative;
      display: inline-block;
    }
    .m-agency-depth {
      position: absolute;
      inset: 0;
      font-family: "Barlow Condensed", sans-serif;
      font-size: clamp(54px, 15.2vw, 74px);
      font-weight: 800;
      letter-spacing: 0.09em;
      line-height: 0.90;
      text-transform: uppercase;
      color: transparent;
      pointer-events: none;
      user-select: none;
      text-shadow:
        0 1px 0 rgba(212, 208, 224, 0.34),
        0 2px 0 rgba(74, 72, 92, 0.92),
        0 3px 0 rgba(48, 46, 64, 0.96),
        0 4px 0 rgba(30, 30, 44, 0.98),
        0 5px 0 rgba(18, 18, 28, 1.0),
        0 6px 0 rgba(10, 10, 18, 1.0),
        0 13px 24px rgba(0, 0, 0, 0.76);
    }
    .m-agency-face {
      position: relative;
      display: inline-block;
      font-family: "Barlow Condensed", sans-serif;
      font-size: clamp(54px, 15.2vw, 74px);
      font-weight: 800;
      letter-spacing: 0.09em;
      line-height: 0.90;
      text-transform: uppercase;
      background: linear-gradient(
        180deg,
        #ffffff 0%,
        #f5f3fa 28%,
        color-mix(in srgb, var(--m-acc-a) 34%, #d8d4e4) 64%,
        #9692aa 100%
      );
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .m-agency-subword {
      font-family: "Barlow Condensed", sans-serif;
      font-size: clamp(19px, 5.4vw, 25px);
      font-weight: 800;
      letter-spacing: 0.34em;
      text-indent: 0.34em;
      text-transform: uppercase;
      color: rgba(244, 241, 248, 0.90);
      text-shadow:
        0 1px 0 rgba(46, 44, 62, 0.92),
        0 2px 0 rgba(16, 16, 26, 0.96),
        0 6px 14px rgba(0, 0, 0, 0.65);
      margin-top: 2px;
    }
    .m-agency-unit {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11.5px;
      font-weight: 800;
      letter-spacing: 0.28em;
      text-indent: 0.28em;
      text-transform: uppercase;
      color: rgba(212, 72, 76, 0.92);
      margin-top: 8px;
    }
    .m-head {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 4px;
      flex: 0 0 auto;
      padding-bottom: 10px;
      position: relative;
    }
    .m-head::after {
      content: "";
      position: absolute;
      left: 12%;
      right: 12%;
      bottom: 0;
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(242, 240, 236, 0.16), transparent);
    }
    .m-kicker {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.26em;
      text-transform: uppercase;
      color: color-mix(in srgb, var(--m-acc-a) 84%, #f2f0ec);
    }
    .m-title-row {
      display: inline-flex;
      align-items: baseline;
      justify-content: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    /* Desktop-Caliber Liquid-Porcelain & Lead-Accent Naming Shader adapted for Horizontal Mobile (Zero main-thread repaint!) */
    .m-title {
      font-family: "Barlow Condensed", sans-serif;
      font-size: clamp(30px, 8.6vw, 40px);
      font-weight: 800;
      letter-spacing: 0.10em;
      line-height: 0.96;
      text-transform: uppercase;
      background: linear-gradient(
        118deg,
        #dcd7e6 0%,
        #fbf9f5 32%,
        var(--m-acc-a) 54%,
        #ffffff 74%,
        #cfc9dc 100%
      );
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .m-title .m-lead {
      background: linear-gradient(
        135deg,
        #ffffff 0%,
        var(--m-acc-a) 42%,
        var(--m-acc-b) 78%,
        #f7f4ee 100%
      );
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .m-native {
      font-family: "M PLUS 1", "Zen Kaku Gothic New", sans-serif;
      font-size: clamp(14px, 4vw, 18px);
      font-weight: 800;
      letter-spacing: 0.18em;
      background: linear-gradient(125deg, var(--m-acc-a) 0%, #f4efe6 55%, var(--m-acc-b) 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    /* Frameless Editorial Underline Tabs (Zero Pill Wrapper) */
    .m-subtabs {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 22px;
      margin-top: 6px;
    }
    .m-subtab {
      position: relative;
      min-height: 34px;
      padding: 4px 2px;
      border: none;
      background: transparent;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: rgba(242, 240, 236, 0.44);
      cursor: pointer;
      transition: color 0.2s ease;
    }
    .m-subtab.is-active {
      color: #f4efe6;
    }
    .m-subtab.is-active::after {
      content: "";
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 1.5px;
      background: linear-gradient(90deg, transparent, var(--m-acc-a), transparent);
    }
    .m-scroll {
      flex: 1 1 auto;
      overflow-y: auto;
      overflow-x: hidden;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior: contain;
      padding-top: 12px;
      scrollbar-width: none;
    }
    .m-scroll::-webkit-scrollbar {
      display: none;
    }
    .m-lore {
      font-family: "Barlow", "Zen Kaku Gothic New", sans-serif;
      font-size: 13.5px;
      font-weight: 500;
      line-height: 1.50;
      text-align: center;
      color: rgba(242, 240, 236, 0.84);
      margin: 0 auto 14px;
      max-width: 340px;
    }
    /* Frameless Hairline Editorial Spec Ledger (Zero Mini-Boxes) */
    .m-spec-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: 18px;
      row-gap: 0;
      padding-bottom: 14px;
    }
    .m-spec-cell {
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      padding: 9px 4px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.08);
    }
    .m-spec-lbl {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: rgba(242, 240, 236, 0.44);
    }
    .m-spec-val {
      margin-top: 2px;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 17px;
      font-weight: 800;
      letter-spacing: 0.07em;
      color: #f4efe6;
      line-height: 1.15;
    }
    .m-spec-val.is-featured {
      color: var(--m-acc-a);
      text-shadow: 0 0 14px color-mix(in srgb, var(--m-acc-a) 35%, transparent);
    }
    .m-spec-val.is-sealed {
      font-size: 13px;
      color: rgba(208, 72, 76, 0.92);
      letter-spacing: 0.12em;
    }
    .m-note-list {
      display: flex;
      flex-direction: column;
      gap: 0;
      margin-bottom: 12px;
    }
    .m-note-item {
      padding: 10px 6px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.08);
      text-align: center;
    }
    .m-note-body {
      margin-top: 3px;
      font-family: "Barlow", "Zen Kaku Gothic New", sans-serif;
      font-size: 13.5px;
      line-height: 1.44;
      color: rgba(242, 240, 236, 0.88);
    }
    .m-section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin: 14px 2px 6px;
      padding-bottom: 5px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.14);
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.20em;
      text-transform: uppercase;
      color: color-mix(in srgb, var(--m-acc-a) 84%, #f2f0ec);
    }
    .m-section-sub {
      color: rgba(242, 240, 236, 0.46);
      font-weight: 700;
      letter-spacing: 0.14em;
    }
    .m-pillar-list {
      display: flex;
      flex-direction: column;
      margin: 2px 0 12px;
    }
    .m-pillar-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding: 7px 4px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.08);
    }
    .m-pillar-lbl {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: rgba(242, 240, 236, 0.48);
      flex: 0 0 auto;
    }
    .m-pillar-val {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 14.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #f4efe6;
      text-align: right;
      line-height: 1.2;
    }
    .m-roles-line {
      margin-top: 6px;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11.5px;
      font-weight: 700;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: rgba(182, 188, 212, 0.88);
    }
    /* Frameless Category Underline Bar + Sharp Architectural Expression Shader Blades */
    .m-cat-bar {
      display: flex;
      align-items: center;
      justify-content: center;
      column-gap: 16px;
      row-gap: 4px;
      flex-wrap: wrap;
      margin-top: 6px;
      width: 100%;
    }
    .m-cat-bar::-webkit-scrollbar {
      display: none;
    }
    .m-cat-btn {
      position: relative;
      flex: 0 0 auto;
      min-height: 32px;
      padding: 4px 2px;
      border: none;
      background: transparent;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 12.5px;
      font-weight: 800;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: rgba(242, 240, 236, 0.44);
      cursor: pointer;
    }
    .m-cat-btn.is-active {
      color: #f4efe6;
    }
    .m-cat-btn.is-active::after {
      content: "";
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      height: 1.5px;
      background: linear-gradient(90deg, transparent, var(--m-acc-a), transparent);
    }
    @keyframes flameFilament {
      0%, 100% { transform: scaleX(0.96); opacity: 0.68; }
      45% { transform: scaleX(1.04); opacity: 0.90; }
      75% { transform: scaleX(0.99); opacity: 0.76; }
    }
    @keyframes flameLickA {
      0%, 100% { transform: translate3d(-1.5%, 0, 0) scaleY(0.84) scaleX(0.97); opacity: 0.46; }
      38% { transform: translate3d(1.5%, -1.5px, 0) scaleY(1.16) scaleX(1.03); opacity: 0.72; }
      70% { transform: translate3d(-0.8%, -0.5px, 0) scaleY(0.95) scaleX(1.00); opacity: 0.54; }
    }
    .m-exp-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: 16px;
      row-gap: 6px;
      padding-bottom: 14px;
    }
    /* Frameless Ethereal Flame-Line Expression Triggers (Faded Ends, Zero Blur Filter Cost, 100% GPU Transform/Opacity) */
    .m-exp-btn {
      position: relative;
      min-height: 48px;
      padding: 10px 10px 12px;
      border: none;
      background: transparent;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 17.5px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgba(244, 239, 230, 0.62);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      isolation: isolate;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.16s ease, color 0.26s ease, text-shadow 0.28s ease;
    }
    /* Ethereal Feathered Rising Flame Plume (Pure radial alpha falloff — zero expensive CSS mask or blur!) */
    .m-exp-btn::before {
      content: "";
      position: absolute;
      left: 10%;
      right: 10%;
      bottom: 2px;
      height: 20px;
      pointer-events: none;
      z-index: -1;
      opacity: 0;
      transform-origin: 50% 100%;
      will-change: transform, opacity;
      background:
        radial-gradient(24% 88% at 32% 100%, rgba(214, 72, 52, 0.40) 0%, rgba(182, 42, 48, 0.12) 52%, transparent 100%),
        radial-gradient(30% 100% at 50% 100%, rgba(255, 198, 134, 0.46) 0%, rgba(218, 76, 54, 0.20) 48%, transparent 100%),
        radial-gradient(24% 86% at 68% 100%, rgba(210, 68, 50, 0.36) 0%, rgba(176, 40, 46, 0.10) 52%, transparent 100%);
      transition: opacity 0.30s ease;
    }
    /* Ethereal Tapered Molten Baseline (Softly fades to 0% opacity at both ends!) */
    .m-exp-btn::after {
      content: "";
      position: absolute;
      left: 16%;
      right: 16%;
      bottom: 3px;
      height: 1.5px;
      border-radius: 99px;
      pointer-events: none;
      will-change: transform, opacity;
      background: linear-gradient(90deg, transparent 0%, rgba(242, 240, 236, 0.10) 50%, transparent 100%);
      transition: left 0.32s ease, right 0.32s ease, opacity 0.28s ease;
    }
    .m-exp-btn:active {
      transform: scale(0.96);
    }
    .m-exp-btn.is-active {
      color: #fff8f2;
      text-shadow:
        0 2px 10px rgba(224, 82, 56, 0.44),
        0 0 20px rgba(255, 186, 118, 0.20);
    }
    .m-exp-btn.is-active::before {
      opacity: 0.72;
    }
    .m-exp-btn.is-active::after {
      left: 8%;
      right: 8%;
      height: 1.75px;
      background: linear-gradient(
        90deg,
        transparent 0%,
        rgba(176, 42, 46, 0.16) 14%,
        rgba(224, 86, 58, 0.68) 32%,
        rgba(255, 218, 168, 0.88) 50%,
        rgba(224, 86, 58, 0.68) 68%,
        rgba(176, 42, 46, 0.16) 86%,
        transparent 100%
      );
      animation: flameFilament 2.6s ease-in-out infinite;
    }
    /* Clean Inline 16:9 Phone Video Player (Plays Directly In Place — Zero Popup, Zero AI Slop) */
    .m-video-stage {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      margin-bottom: 14px;
      overflow: hidden;
      background:
        radial-gradient(80% 90% at 50% 42%, color-mix(in srgb, var(--m-acc-a) 16%, transparent), transparent 72%),
        linear-gradient(180deg, rgba(16, 16, 24, 0.88) 0%, rgba(8, 8, 13, 0.96) 100%);
      border-top: 1px solid rgba(242, 240, 236, 0.16);
      border-bottom: 1px solid rgba(242, 240, 236, 0.14);
    }
    .m-video-cover {
      width: 100%;
      height: 100%;
      border: none;
      background: transparent;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      padding: 16px;
      cursor: pointer;
      color: #f4efe6;
      -webkit-tap-highlight-color: transparent;
      transition: background 0.2s ease, opacity 0.22s ease;
    }
    .m-video-cover:active {
      background: rgba(242, 240, 236, 0.04);
    }
    .m-play-glyph {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 1px solid rgba(242, 240, 236, 0.42);
      background: rgba(242, 240, 236, 0.05);
      display: flex;
      align-items: center;
      justify-content: center;
      transition: transform 0.16s ease, border-color 0.2s ease, background 0.2s ease;
    }
    .m-video-cover:active .m-play-glyph {
      transform: scale(0.93);
      border-color: var(--m-acc-a);
      background: rgba(242, 240, 236, 0.12);
    }
    .m-play-glyph svg {
      width: 16px;
      height: 16px;
      fill: #f4efe6;
      transform: translateX(1.5px);
    }
    .m-video-lbl {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 20px;
      font-weight: 800;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #f4efe6;
    }
    .m-video-sub {
      font-family: "Barlow Condensed", sans-serif;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.26em;
      text-transform: uppercase;
      color: rgba(242, 240, 236, 0.48);
    }
    .m-video-stage iframe,
    .m-video-stage video {
      width: 100%;
      height: 100%;
      border: none;
      display: block;
      background: #060609;
    }
    .m-video-stop {
      position: absolute;
      top: 8px;
      right: 8px;
      z-index: 4;
      width: 32px;
      height: 32px;
      border-radius: 50%;
      border: 1px solid rgba(242, 240, 236, 0.24);
      background: rgba(8, 8, 13, 0.78);
      color: #f4efe6;
      font-size: 16px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .m-voice-row {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 18px;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.08);
    }
    .m-voice-btn {
      min-height: 40px;
      padding: 4px 6px;
      border: none;
      background: transparent;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgba(244, 239, 230, 0.86);
      display: inline-flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
    .m-voice-btn.is-active {
      color: #d64b4f;
      text-shadow: 0 0 12px rgba(196, 58, 62, 0.45);
    }
    .m-eq {
      display: inline-flex;
      align-items: center;
      gap: 2.5px;
      height: 14px;
    }
    .m-eq i {
      display: block;
      width: 2.5px;
      border-radius: 1px;
      background: currentColor;
    }
    .m-eq i:nth-child(1) { height: 6px; }
    .m-eq i:nth-child(2) { height: 13px; }
    .m-eq i:nth-child(3) { height: 9px; }
    .m-sched-list {
      display: flex;
      flex-direction: column;
      padding-bottom: 12px;
    }
    .m-sched-row {
      display: grid;
      grid-template-columns: 44px 54px minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      padding: 9px 2px;
      border-bottom: 1px solid rgba(242, 240, 236, 0.08);
      font-family: "Barlow Condensed", sans-serif;
    }
    .m-sched-day {
      font-size: 16px;
      font-weight: 800;
      color: #c43a3e;
      letter-spacing: 0.08em;
    }
    .m-sched-time {
      font-size: 16px;
      font-weight: 700;
      color: var(--m-acc-a);
    }
    .m-sched-show {
      font-size: 15.5px;
      font-weight: 700;
      letter-spacing: 0.07em;
      color: rgba(244, 239, 230, 0.92);
      text-align: right;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* Frameless Architectural 2-Column Links Grid (Large Touch Targets, Zero Pill Boxes) */
    .m-links-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: 16px;
      row-gap: 4px;
      padding-bottom: 14px;
    }
    .m-link-card {
      min-height: 54px;
      padding: 10px 8px;
      border: none;
      border-bottom: 1px solid rgba(242, 240, 236, 0.11);
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 11px;
      text-decoration: none;
      color: #f4efe6;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 18px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      -webkit-tap-highlight-color: transparent;
      transition: transform 0.14s ease, border-color 0.2s ease, color 0.2s ease;
    }
    .m-link-card:active {
      transform: scale(0.96);
      border-bottom-color: var(--m-acc-a);
      color: var(--m-acc-a);
    }
    .m-link-card svg {
      width: 21px;
      height: 21px;
      flex: 0 0 auto;
      fill: currentColor;
    }
    .m-countdown {
      text-align: center;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 34px;
      font-weight: 800;
      letter-spacing: 0.12em;
      color: #c43a3e;
      margin: 4px 0 8px;
    }
    .m-cta-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      min-height: 46px;
      padding: 10px 16px;
      margin-top: 12px;
      border: none;
      border-top: 1px solid rgba(242, 240, 236, 0.16);
      border-bottom: 1px solid rgba(242, 240, 236, 0.16);
      background: linear-gradient(90deg, transparent, rgba(242, 240, 236, 0.09), transparent);
      color: #ffffff;
      font-family: "Barlow Condensed", sans-serif;
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.20em;
      line-height: 1.2;
      text-align: center;
      text-decoration: none;
      text-transform: uppercase;
      box-sizing: border-box;
      cursor: pointer;
    }
  }
  .dn-clip {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    clip-path: polygon(15px 0, 100% 0, 100% calc(100% - 15px), calc(100% - 15px) 100%, 0 100%, 0 15px);
    background: radial-gradient(circle at 50% 35%, rgba(28, 24, 38, 0.90), rgba(8, 8, 13, 0.96));
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .dn-clip::after {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(140deg, rgba(242, 240, 236, 0.12) 0%, transparent 38%, transparent 72%, rgba(200, 196, 212, 0.10) 100%);
    pointer-events: none;
  }
  .dn-frame {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    overflow: visible;
  }
  .dn-frame polygon {
    fill: none;
    stroke: rgba(244, 239, 230, 0.26);
    stroke-width: 1.1;
    transition: stroke 0.28s ease;
  }
  .dn-card:hover .dn-frame polygon {
    stroke: rgba(200, 196, 212, 0.74);
  }
  .dn-card.is-active .dn-frame polygon {
    stroke: #f2f0ec;
    stroke-width: 1.4;
  }
  .dn-clip img,
  .dn-clip canvas.dn-icon-canvas {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    filter: saturate(0.62) brightness(0.80);
    transition: filter 0.32s ease, transform 0.36s ease;
    pointer-events: none;
  }
  .dn-card:hover .dn-clip img,
  .dn-card.is-active .dn-clip img,
  .dn-card:hover .dn-clip canvas.dn-icon-canvas,
  .dn-card.is-active .dn-clip canvas.dn-icon-canvas {
    filter: saturate(1.04) brightness(1.01);
  }
  .dn-kanji {
    font-family: "M PLUS 1", "Zen Kaku Gothic New", sans-serif;
    font-size: 46px;
    font-weight: 800;
    color: #c8c4d4;
    line-height: 1;
    pointer-events: none;
  }
  #agency-roster-bar .dn-kanji {
    font-size: 36px;
  }
  .dn-seal-aura {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 50% 48%, rgba(200, 55, 59, 0.14), rgba(10, 6, 12, 0.68) 65%, rgba(200, 55, 59, 0.30) 100%);
    box-shadow: inset 0 0 24px rgba(200, 55, 59, 0.34);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.36s ease;
  }
  /* Airy, non-backgrounded neon-sign glowing SEALED marquee streams (shared by DUO & Agency) */
  .dn-tape-band {
    position: absolute;
    left: -46%;
    right: -46%;
    padding: 0;
    background: transparent;
    border: none;
    overflow: hidden;
    -webkit-mask-image: linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.90) 24%, rgba(0, 0, 0, 0.90) 76%, transparent 100%);
    mask-image: linear-gradient(90deg, transparent 0%, rgba(0, 0, 0, 0.90) 24%, rgba(0, 0, 0, 0.90) 76%, transparent 100%);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.45s ease;
  }
  .dn-tape-band.is-l1 {
    top: 20%;
    animation: dnFloatC 10.5s ease-in-out infinite;
  }
  .dn-tape-band.is-l2 {
    top: 48%;
    animation: dnFloatA 9.2s ease-in-out infinite;
  }
  .dn-tape-band.is-l3 {
    top: 76%;
    animation: dnFloatB 11.4s ease-in-out infinite;
  }
  .dn-tape-track {
    display: inline-flex;
    white-space: nowrap;
    will-change: transform;
    font-family: "Barlow Condensed", sans-serif;
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 0.30em;
    color: rgba(255, 224, 226, 0.92);
    text-shadow:
      0 0 6px rgba(200, 55, 59, 0.96),
      0 0 16px rgba(200, 55, 59, 0.72),
      0 0 28px rgba(200, 55, 59, 0.38);
  }
  .dn-tape-band.is-l1 .dn-tape-track { animation: dnTapeScrollRev 52s linear infinite; font-size: 11px; opacity: 0.48; }
  .dn-tape-band.is-l2 .dn-tape-track { animation: dnTapeScroll 36s linear infinite; font-size: 13px; opacity: 0.94; }
  .dn-tape-band.is-l3 .dn-tape-track { animation: dnTapeScrollRev 44s linear infinite; font-size: 11px; opacity: 0.56; }
  .dn-tape-track span {
    padding-right: 28px;
  }
  .is-predebut .dn-card {
    filter: drop-shadow(0 0 14px rgba(196, 58, 62, 0.20)) drop-shadow(0 10px 22px rgba(0, 0, 0, 0.58));
  }
  .is-predebut .dn-card.is-active {
    filter: drop-shadow(0 0 22px rgba(196, 58, 62, 0.36)) drop-shadow(0 0 14px rgba(200, 196, 212, 0.28)) drop-shadow(0 14px 28px rgba(0, 0, 0, 0.70));
  }
  .is-predebut .dn-frame polygon {
    stroke: rgba(196, 58, 62, 0.40);
  }
  .is-predebut .dn-card.is-active .dn-frame polygon {
    stroke: rgba(242, 240, 236, 0.86);
  }
  .is-predebut .dn-card .dn-clip img,
  .is-predebut .dn-card:hover .dn-clip img,
  .is-predebut .dn-card.is-active .dn-clip img,
  .is-predebut .dn-card .dn-clip canvas.dn-icon-canvas,
  .is-predebut .dn-card:hover .dn-clip canvas.dn-icon-canvas,
  .is-predebut .dn-card.is-active .dn-clip canvas.dn-icon-canvas {
    opacity: 0 !important;
    filter: brightness(0) !important;
    visibility: hidden !important;
  }
  .is-predebut .dn-card .dn-kanji,
  .is-predebut .dn-card:hover .dn-kanji,
  .is-predebut .dn-card.is-active .dn-kanji {
    opacity: 0 !important;
    visibility: hidden !important;
  }
  .is-predebut .dn-seal-aura {
    opacity: 1;
    animation: dnAuraPulse 5.2s ease-in-out infinite;
  }
  .is-predebut .dn-tape-band.is-l1 { opacity: 0.65; }
  .is-predebut .dn-tape-band.is-l2 { opacity: 0.96; }
  .is-predebut .dn-tape-band.is-l3 { opacity: 0.72; }
`;
document.head.appendChild(modalFxStyle);

// ============================================================================
// 1. PURE ANIME & PBR SHADERS (WALL, SMOKE, HERO INK, SCULPTED UI, ROSTER)
// ============================================================================
const QUAD_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const WALL_FRAG = /* glsl */ `
in vec2 vUv;

uniform sampler2D uBgTimerTex;
uniform vec2 uResolution;
uniform vec2 uCharCenter;
uniform vec2 uUiAnchor;
uniform vec2 uPointer;
uniform vec3 uAccentA;
uniform vec3 uAccentB;
uniform float uTime;
uniform float uStage;
uniform float uStageVel;
uniform float uAirPressure;
uniform float uTransPulse;
uniform float uPortalWarp;
uniform float uPortalHit;
uniform vec2 uPortalPivot;
uniform float uIsDuo;
uniform float uIsAgency;
uniform float uAudioLevel;
uniform float uSiteReady;
uniform float uBgTimerAlpha;
uniform float uBgTimerBlur;
uniform float uQuality;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 2.04 + vec2(0.14, 0.27);
    a *= 0.5;
  }
  return v;
}

float fbm2Wall(vec2 p) {
  float v = noise(p) * 0.65;
  v += noise(p * 2.04 + vec2(0.14, 0.27)) * 0.35;
  return v;
}

float cloudDensity(vec2 p, float t, float stageOffset) {
  if (uQuality < 0.5) {
    vec2 q = vec2(fbm(p + vec2(t * 0.028, -stageOffset * 1.15)), 0.35);
    return fbm(p + 1.55 * q + vec2(0.0, -t * 0.03 - stageOffset * 1.65));
  }
  vec2 q = vec2(
    fbm(p + vec2(t * 0.028, -stageOffset * 1.15)),
    fbm(p + vec2(4.2, -t * 0.020 - stageOffset * 0.85))
  );
  return fbm(p + 2.0 * q + vec2(0.0, -t * 0.03 - stageOffset * 1.65));
}

void main() {
  vec2 uv = vUv;
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  vec3 obsidian = vec3(0.012, 0.012, 0.017);
  vec3 velvetSlate = vec3(0.058, 0.054, 0.076);

  vec2 cloudUv = p * 1.38 + vec2(0.0, -uStage * 1.45);
  vec3 portalColorAdd = vec3(0.0);
  if (uPortalWarp > 0.005 || uPortalHit > 0.005) {
    // Calm architectural studio spotlight & soft horizon sheen (zero anime speed-lines or muddy brown!)
    vec2 dp = p - uPortalPivot;
    float rEll = length(dp * vec2(0.68, 1.35));
    float studioKey = exp(-rEll * rEll * 3.2) * 0.14 * uPortalWarp;
    float lightBeam = exp(-pow(max(abs(dp.x * 0.45 - dp.y * 0.90 + sin(uTime * 0.45) * 0.08), 1e-4) * 3.2, 2.0));
    float beamEnv = exp(-rEll * 1.1) * 0.085 * uPortalWarp;
    float subtleHorizon = exp(-abs(dp.y) * 24.0) * exp(-dp.x * dp.x * 1.8) * 0.16 * uPortalHit;

    vec3 execTint = mix(vec3(0.557, 0.518, 0.722), uAccentA, 0.58);
    portalColorAdd += execTint * (studioKey + lightBeam * beamEnv);
    portalColorAdd += mix(uAccentA, vec3(0.98, 0.95, 0.89), 0.55) * subtleHorizon;
  }
  float lowerMist = 1.0 - smoothstep(0.05, 0.68, uv.y);
  vec2 charDelta = (uv - uCharCenter) * vec2(aspect * 0.82, 0.96);
  float charR = length(charDelta);
  float backHalo = exp(-charR * charR * (2.6 - uAudioLevel * 0.72));
  float outerRimHalo = 0.0;
  float cBase = 0.5;
  float cloudRim = 0.38;
  vec3 col = obsidian;

  // Strictly branch Mobile creative analytic-silk shader vs Desktop multi-octave fBm clouds!
  if (uQuality < 0.25) {
    // Ultra-fast Phone Creative Background (zero fbm loops — pure analytic silk ribbons + architectural light ribs + studio halo!)
    float tSlow = uTime * 0.28;
    float s1 = sin(p.y * 3.1 - tSlow + sin(p.x * 2.4 + tSlow * 0.7) * 1.15);
    float s2 = cos(p.x * 2.8 - p.y * 2.2 + tSlow * 0.85 + cos(p.y * 3.6 - tSlow * 0.5) * 0.8);
    float silkFold = smoothstep(-0.35, 0.92, s1 * 0.55 + s2 * 0.45);
    float silkCrest = pow(clamp(1.0 - abs(s1 * 0.65 + s2 * 0.35), 0.0, 1.0), 4.5);

    // Subtle vertical fluted studio louvers catching diagonal moonlight
    float flutes = pow(0.5 + 0.5 * sin(p.x * 22.0 + s1 * 0.45), 6.0) * smoothstep(0.15, 0.95, uv.y) * 0.11;
    // Soft diagonal atmospheric key beam across upper stage behind the Live2D model
    float diagBeam = exp(-pow((p.x * 0.78 - (uv.y - 0.68) * 0.58) * 2.4, 2.0)) * smoothstep(0.25, 0.95, uv.y);

    cBase = mix(0.24, 0.84, silkFold * 0.60 + backHalo * 0.40);
    float agBoost = mix(1.0, 1.48, uIsAgency);
    col = mix(obsidian, velvetSlate, smoothstep(0.14, 0.90, cBase) * (0.50 + lowerMist * 0.28 + backHalo * 0.72) * agBoost);
    col += mix(uAccentB, uAccentA, 0.44) * silkCrest * (0.10 + backHalo * 0.12) * agBoost;
    col += mix(uAccentA, vec3(0.95, 0.93, 0.98), 0.38) * (diagBeam * 0.095 + flutes) * agBoost;
    col += mix(uAccentA, uAccentB, 0.38) * backHalo * (0.15 + uAudioLevel * 0.18) * uSiteReady;
  } else if (uIsAgency > 0.5) {
    vec2 slowDrift = vec2(sin(uTime * 0.07 + uStage * 0.6) * 0.28, -uTime * 0.028 - uStage * 0.55);
    float mistA = cloudDensity(p * 1.05 + slowDrift, uTime * 0.65, uStage * 0.55);
    float mistB = fbm2Wall(p * 1.55 - slowDrift * 0.7 + vec2(3.1, 1.7));
    float mistRim = clamp((-dFdx(mistA) * 0.45 - dFdy(mistA) * 0.75) * 210.0 + 0.36, 0.0, 1.0);
    cBase = mistA;

    vec3 deepObs = vec3(0.010, 0.011, 0.016);
    vec3 velvetVeil = mix(vec3(0.034, 0.034, 0.048), uAccentB * 0.16, 0.42);
    float billow = smoothstep(0.20, 0.84, mistA * 0.65 + mistB * 0.35);

    float diagSweep = (uv.x - 0.5) * aspect * 0.55 + (uv.y - 0.48) * 0.48 + sin(uTime * 0.11 + uStage * 1.1) * 0.24;
    float wideBand = exp(-diagSweep * diagSweep * 1.25);

    col = mix(deepObs, velvetVeil, billow * (0.55 + wideBand * 0.45));
    col += mix(uAccentA, vec3(0.95, 0.91, 0.84), 0.22) * pow(max(mistRim, 1e-4), 2.2) * mistA * (0.068 + wideBand * 0.055 + uAudioLevel * 0.06);
    col += mix(uAccentB, vec3(0.557, 0.518, 0.722), 0.32) * pow(max(mistB, 1e-4), 2.4) * (0.052 + (1.0 - uv.y) * 0.045);
  } else {
    cBase = cloudDensity(cloudUv, uTime, uStage);
    cloudRim = clamp((-dFdx(cBase) * 0.55 - dFdy(cBase) * 0.75) * 260.0 + 0.38, 0.0, 1.0);
    float charAng = atan(charDelta.y, charDelta.x);
    float haloHarmonic = sin(charAng * 6.0 + uTime * 2.1) * 0.014 * uAudioLevel;
    float haloRadius = 0.42 + uAudioLevel * 0.055 + haloHarmonic;
    outerRimHalo = exp(-abs(charR - haloRadius) * (11.5 - uAudioLevel * 3.0)) * (0.12 + uAudioLevel * 0.44) * uSiteReady * (1.0 - uIsDuo);
    col = mix(obsidian, velvetSlate, smoothstep(0.24, 0.86, cBase) * (0.42 + lowerMist * 0.50 + backHalo * 0.65));
  }

  if (uBgTimerAlpha > 0.005) {
    vec2 timerUv = (uv - vec2(0.5, 0.50)) * vec2(0.98, 2.05) + 0.5;
    if (timerUv.x >= 0.0 && timerUv.x <= 1.0 && timerUv.y >= 0.0 && timerUv.y <= 1.0) {
      float blurR = uBgTimerBlur * 0.026 + uAirPressure * 0.012;
      float tSample = texture(uBgTimerTex, timerUv).a;
      if (blurR > 0.0005) {
        float sum = tSample * 0.20;
        for (int i = 0; i < 8; i++) {
          float ang = float(i) * 0.78539816;
          vec2 off = vec2(cos(ang), sin(ang) * 1.4) * blurR;
          sum += texture(uBgTimerTex, clamp(timerUv + off, 0.0, 1.0)).a * 0.10;
        }
        tSample = sum;
      }
      float mistVeil = mix(1.0, 0.45, cBase);
      vec3 timerCol = mix(uAccentA, vec3(0.96, 0.92, 0.84), 0.35);
      col += timerCol * tSample * uBgTimerAlpha * mistVeil;
    }
  }

  float nonAgency = 1.0 - uIsAgency;
  col += uAccentA * pow(max(cloudRim, 1e-4), 2.1) * cBase * (0.115 + backHalo * (0.18 + uAudioLevel * 0.22) + lowerMist * 0.09) * nonAgency;
  col += uAccentB * pow(max(cBase, 1e-4), 2.7) * (0.045 + backHalo * (0.13 + uAudioLevel * 0.16)) * nonAgency;
  col += mix(uAccentA, uAccentB, 0.36 + 0.20 * uAudioLevel) * (backHalo * (0.08 + uAudioLevel * 0.18) * mix(1.0, 0.55, uIsAgency) + outerRimHalo);

  float planeCoord = (uv.x - 0.5) * aspect * 0.78 + (uv.y - 0.5) * 0.34 - sin(uStage * 1.15) * 0.22;
  float curtainBands = pow(max(0.5 + 0.5 * cos(planeCoord * 4.2 + uTime * 0.12), 1e-4), 3.0);
  float softMask = exp(-planeCoord * planeCoord * 0.95) * smoothstep(0.0, 0.85, uv.y);

  vec2 uiDelta = (uv - uUiAnchor) * vec2(aspect * 0.68, 0.95);
  float uiLightPool = exp(-dot(uiDelta, uiDelta) * 2.6) * uSiteReady;

  col += mix(uAccentA, uAccentB, 0.35) * curtainBands * softMask * 0.09 * nonAgency;
  col += mix(uAccentB, uAccentA, 0.4) * uiLightPool * (0.065 + 0.03 * sin(uTime * 0.9)) * nonAgency;
  col += portalColorAdd;

  if (uAirPressure > 0.005 && uIsAgency < 0.5) {
    float dxChar = (uv.x - uCharCenter.x) * aspect;
    float dyChar = uv.y - uCharCenter.y;
    float bodyDeflect = exp(-dxChar * dxChar * 14.0) * exp(-dyChar * dyChar * 3.5);
    float deflectedX = uv.x + sign(dxChar + 1e-4) * bodyDeflect * 0.10;

    float streakA = noise(vec2(deflectedX * 68.0, uv.y * 2.2 - uStage * 14.0 - uTime * 2.5));
    float streakB = noise(vec2(deflectedX * 135.0 + 7.3, uv.y * 3.6 - uStage * 22.0));
    float needles = pow(max(clamp(streakA * 0.6 + streakB * 0.4, 0.0, 1.0), 1e-4), 4.2);

    float airFlank = smoothstep(0.06, 0.38, abs(dxChar)) * (0.55 + 0.45 * smoothstep(0.0, 0.5, abs(uv.x - 0.5)));

    float shockY = uCharCenter.y + sign(uStageVel + 1e-4) * 0.24 - dxChar * dxChar * 0.85 * sign(uStageVel + 1e-4);
    float bowShock = exp(-abs(uv.y - shockY) * 26.0) * exp(-dxChar * dxChar * 4.5);

    vec3 airCol = mix(uAccentA, vec3(0.98, 0.95, 0.88), 0.55);
    col += airCol * (needles * airFlank * 0.48 + bowShock * 0.26) * uAirPressure;
  }

  col *= 1.0 - dot(p * 0.46, p * 0.46) * 0.42;
  float dither = (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  fragColor = vec4(col + dither, 1.0);
}
`;

// Foreground Opening Veil Smoke (Strictly parts during intro, then fades to 0 — never covers models/text afterward!)
const SMOKE_3D_VERT = /* glsl */ `
uniform float uTime;
uniform float uOpeningVeil;
uniform float uStage;
uniform float uAirPressure;
uniform float uPortalWarp;
uniform float uIsAgency;

out vec2 vLocalUv;
out float vDepthFade;
out float vSeed;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  return fract(p * p);
}

void main() {
  vLocalUv = uv * 2.0 - 1.0;
  float id = float(gl_InstanceID);
  float s1 = hash11(id * 1.37 + 2.1);
  float s2 = hash11(id * 2.91 + 5.7);
  float s3 = hash11(id * 4.13 + 9.3);
  vSeed = s1;

  float sideDir = s1 < 0.5 ? -1.0 : 1.0;
  float partProgress = 1.0 - uOpeningVeil;

  float introX = (s1 - 0.5) * 2.3 + sin(uTime * 0.18 + id) * 0.16;
  float introY = (s2 - 0.5) * 1.40;
  float px = introX + sideDir * partProgress * (1.85 + s2 * 0.85);
  float py = introY + sin(id * 2.1 + uTime * 0.15) * 0.25 * partProgress;
  float zPos = mix(0.35, 1.90, id / 7.0) + partProgress * 0.55;

  float baseScale = mix(2.5, 3.9, s2) * mix(1.30, 0.95, partProgress);
  float rot = uTime * (0.025 + s3 * 0.03) * sideDir + s1 * 6.2831;
  float c = cos(rot), s = sin(rot);
  vec3 pos = position * baseScale;
  vec3 rotated = vec3(pos.x * c - pos.y * s, pos.x * s + pos.y * c, 0.0);

  vDepthFade = 0.92 * smoothstep(0.0, 0.65, uOpeningVeil);
  gl_Position = projectionMatrix * viewMatrix * vec4(rotated + vec3(px, py, zPos), 1.0);
}
`;

// Persistent Background Velvet Smoke (Rendered BEHIND Live2D models & text — smooth periodic motion, ZERO fract() jumps!)
const BG_SMOKE_VERT = /* glsl */ `
uniform float uTime;
uniform float uStage;
uniform float uVis;
uniform float uIsAgency;

out vec2 vLocalUv;
out float vDepthFade;
out float vSeed;

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  return fract(p * p);
}

void main() {
  vLocalUv = uv * 2.0 - 1.0;
  float id = float(gl_InstanceID);
  float s1 = hash11(id * 1.53 + 1.9);
  float s2 = hash11(id * 2.87 + 4.3);
  float s3 = hash11(id * 4.29 + 7.7);
  vSeed = s1;

  // Smooth continuous sinusoidal drift (zero fract() wrap-around -> zero abrupt teleporting or corner pops!)
  float phaseX = uTime * (0.055 + s2 * 0.035) + id * 1.91 + uStage * 0.45;
  float phaseY = uTime * (0.042 + s3 * 0.028) + id * 2.47 - uStage * 0.55;
  float px = (s1 - 0.5) * 6.8 + sin(phaseX) * 1.15;
  float py = (s2 - 0.5) * 3.4 + cos(phaseY) * 0.85;
  float pz = mix(-4.8, -1.6, id / 7.0);

  float baseScale = mix(3.4, 5.2, s3);
  float rot = uTime * (0.015 + s1 * 0.018) * (s2 < 0.5 ? -1.0 : 1.0) + s3 * 6.2831;
  float c = cos(rot), s = sin(rot);
  vec3 pos = position * baseScale;
  vec3 rotated = vec3(pos.x * c - pos.y * s, pos.x * s + pos.y * c, 0.0);

  float breath = 0.72 + 0.28 * sin(uTime * 0.22 + id * 1.6);
  vDepthFade = mix(0.32, 0.46, uIsAgency) * breath * uVis;
  gl_Position = projectionMatrix * viewMatrix * vec4(rotated + vec3(px, py, pz), 1.0);
}
`;

const SMOKE_3D_FRAG = /* glsl */ `
in vec2 vLocalUv;
in float vDepthFade;
in float vSeed;

uniform float uTime;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.05 + vec2(0.19, -0.31);
    a *= 0.5;
  }
  return v;
}

void main() {
  float r = length(vLocalUv);
  float radialMask = 1.0 - smoothstep(0.14, 1.0, r);
  if (radialMask <= 0.005) discard;

  vec2 nUv = vLocalUv * 1.75 + vec2(vSeed * 12.0 + uTime * 0.06, -uTime * 0.08);
  float d = fbm3(nUv);
  float rim = clamp((-dFdx(d) * 0.5 - dFdy(d) * 0.85) * 180.0 + 0.42, 0.0, 1.0);

  float density = smoothstep(0.22, 0.78, d) * radialMask * vDepthFade;
  if (density < 0.004) discard;

  vec3 shadowSmoke = vec3(0.014, 0.014, 0.020);
  vec3 litSmoke = mix(vec3(0.15, 0.14, 0.19), mix(uAccentA, uAccentB, 0.35) * 0.44, 0.38);
  vec3 col = mix(shadowSmoke, litSmoke, rim);

  fragColor = vec4(col, clamp(density, 0.0, 0.92));
}
`;

const TYPO_VERT = /* glsl */ `
uniform float uAirSpeed;
out vec2 vUv;
out vec2 vScreenUv;

void main() {
  vUv = uv;
  vec4 worldPos = modelMatrix * vec4(position, 1.0);
  worldPos.y += (worldPos.x * 0.04) * uAirSpeed;
  vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
  vScreenUv = (clipPos.xy / clipPos.w) * 0.5 + 0.5;
  gl_Position = clipPos;
}
`;

const HERO_NAME_FRAG = /* glsl */ `
in vec2 vUv;
in vec2 vScreenUv;

uniform sampler2D uTex;
uniform float uTime;
uniform float uVis;
uniform float uSide;
uniform float uMorphPeak;
uniform float uReveal;
uniform float uAirPressure;
uniform float uAudioLevel;
uniform vec2 uCharCenter;
uniform vec3 uAccentA;
uniform vec3 uAccentB;
uniform vec3 uLeadColA;
uniform vec3 uLeadColB;
uniform float uAccentLead;
uniform float uStagger;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = rot * p * 2.04 + vec2(0.17, -0.23);
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uVis <= 0.005 || uReveal <= 0.005) discard;

  vec2 sampleUv = vUv;
  float introFade = 1.0;

  if (uMorphPeak > 0.005) {
    float ribbon = noise(vUv * vec2(3.2, 10.0) + vec2(uTime * 1.4, -uTime * 1.8));
    sampleUv += vec2((ribbon - 0.5) * 0.10 * uMorphPeak, (vUv.x - 0.5) * 0.12 * uMorphPeak);
    introFade = smoothstep(0.0, 0.35, (1.0 - uMorphPeak * 0.64) - abs(ribbon - 0.5) * 1.35 * uMorphPeak);
    if (introFade < 0.015) discard;
  }

  float inkMask = 1.0;
  float edgeBurn = 0.0;
  if (uReveal < 0.998) {
    float brushField =
      fbm3(vUv * vec2(3.8, 4.6) + vec2(uStagger * 1.7, 0.5)) * 0.48 +
      (1.0 - vUv.y) * 0.36 +
      vUv.x * 0.16;
    float revealFront = mix(-0.18, 1.18, clamp(uReveal, 0.0, 1.0));
    inkMask = 1.0 - smoothstep(revealFront - 0.14, revealFront + 0.02, brushField);
    if (inkMask <= 0.005) discard;
    edgeBurn = (1.0 - smoothstep(0.0, 0.15, abs(brushField - revealFront))) * (1.0 - smoothstep(0.90, 1.0, uReveal));
  }

  sampleUv = clamp(sampleUv, 0.0, 1.0);
  float edgePad =
    smoothstep(0.0, 0.03, sampleUv.x) * (1.0 - smoothstep(0.97, 1.0, sampleUv.x)) *
    smoothstep(0.0, 0.03, sampleUv.y) * (1.0 - smoothstep(0.97, 1.0, sampleUv.y));

  vec2 hDx = dFdx(sampleUv);
  vec2 hDy = dFdy(sampleUv);
  vec4 tex = (
    texture(uTex, clamp(sampleUv + hDx *  0.125 + hDy *  0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + hDx * -0.125 + hDy * -0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + hDx *  0.375 + hDy * -0.125, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + hDx * -0.375 + hDy *  0.125, 0.0, 1.0), -1.0)
  ) * 0.25;
  float a = tex.a * edgePad;

  vec2 nStep = vec2(0.008, 0.0065);
  float aUp = texture(uTex, clamp(sampleUv + vec2(0.0, nStep.y), 0.0, 1.0), 0.0).a * edgePad;
  float aDn = texture(uTex, clamp(sampleUv - vec2(0.0, nStep.y), 0.0, 1.0), 0.0).a * edgePad;
  float aL  = texture(uTex, clamp(sampleUv - vec2(nStep.x, 0.0), 0.0, 1.0), 0.0).a * edgePad;
  float aR  = texture(uTex, clamp(sampleUv + vec2(nStep.x, 0.0), 0.0, 1.0), 0.0).a * edgePad;

  float auraSum = 0.0;
  if (a < 0.94) {
    vec2 auraR = vec2(0.011, 0.009);
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 0.78539816;
      auraSum += textureLod(uTex, clamp(sampleUv + vec2(cos(ang), sin(ang)) * auraR, 0.0, 1.0), 0.0).a * 0.125;
    }
    auraSum *= edgePad;
  }

  if (uAirPressure > 0.01) {
    float split = uAirPressure * 0.0035;
    float aSplit = textureLod(uTex, clamp(sampleUv + vec2(split, split), 0.0, 1.0), 0.0).a;
    a = max(a, aSplit * 0.42 * edgePad);
  }

  float contourGlow = clamp(auraSum * (1.0 - a) * (0.20 + edgeBurn * 0.55), 0.0, 1.0);
  float totalAlpha = clamp(max(a, contourGlow) * inkMask, 0.0, 1.0);
  if (totalAlpha < 0.012) discard;

  float dir = uSide < 0.0 ? (1.0 - vUv.x) : vUv.x;
  float enterCoord = dir * 0.52 + (1.0 - vUv.y) * 0.48;
  float enterThresh = uVis * 1.16;
  if (enterCoord > enterThresh) discard;
  float enterGlint = exp(-abs(enterCoord - enterThresh) * 26.0) * (1.0 - smoothstep(0.88, 1.0, uVis));

  vec2 strokeGrad = vec2(aL - aR, aDn - aUp);
  float edgeMask = clamp(length(strokeGrad) * 1.40, 0.0, 1.0);
  vec2 strokeN = normalize(strokeGrad + vec2(1e-4));
  float keyRim = pow(max(dot(strokeN, normalize(vec2(-0.70, 0.72))), 1e-4), 1.4) * edgeMask;
  float backRim = pow(max(dot(strokeN, normalize(vec2(0.72, -0.68))), 1e-4), 1.8) * edgeMask;

  vec3 porcelainBase = mix(vec3(0.84, 0.80, 0.86), vec3(0.98, 0.95, 0.90), smoothstep(0.12, 0.88, sampleUv.y));
  vec3 leadLacquer = mix(uLeadColB * 1.06, uLeadColA * 1.20, smoothstep(0.16, 0.86, sampleUv.y));
  vec3 fillCol = mix(porcelainBase, leadLacquer, uAccentLead);

  float k1 = fbm3(sampleUv * vec2(4.8, 5.8) + vec2(uStagger * 0.7, -uTime * 0.18));
  float k2 = fbm3(sampleUv * vec2(6.4, 4.2) + vec2(uTime * 0.10, -uTime * 0.24));
  float kintsugi = pow(max(1.0 - abs(k1 - k2) * 8.5, 1e-4), 5.0);

  float slashPhase = fract(uTime * 0.18 - uStagger * 0.085);
  float slashCoord = (sampleUv.x * 0.56 + sampleUv.y * 0.44) - (slashPhase * 2.4 - 0.6);
  float hotCut = 1.0 - smoothstep(0.010, 0.042, abs(slashCoord));
  float warmTrail = exp(-pow(max(abs(slashCoord - 0.06), 1e-4) * 11.0, 2.0));

  vec3 charWarmth = mix(uAccentA, uAccentB, 0.4) * exp(-length((vScreenUv - uCharCenter) * vec2(1.4, 1.0)) * 2.0) * 0.16;

  vec3 litCol = fillCol;
  litCol += mix(uAccentA, vec3(1.0, 0.97, 0.88), 0.35) * kintsugi * (0.42 + 0.48 * uAudioLevel);
  litCol += vec3(1.0, 0.98, 0.92) * hotCut * 0.36 + uAccentA * warmTrail * 0.22;
  litCol += mix(vec3(1.0, 0.97, 0.90), uAccentA, 0.35) * keyRim * 0.48;
  litCol += mix(uAccentB, vec3(0.557, 0.518, 0.722), 0.45) * backRim * 0.30;
  litCol += charWarmth;

  vec3 burnCol = mix(uAccentB * 1.25, mix(uAccentA, vec3(1.0, 0.96, 0.86), 0.48) * 1.45, 0.55 + 0.45 * sin(vUv.y * 8.0));
  litCol = mix(litCol, burnCol, clamp(edgeBurn * 0.85, 0.0, 0.92));

  vec3 auraCol = mix(uAccentA, uAccentB, 0.38) * (0.88 + edgeBurn * 0.65);
  vec3 finalCol = mix(auraCol, litCol, smoothstep(0.06, 0.45, a));
  finalCol += mix(uAccentA, vec3(1.0, 0.96, 0.88), 0.5) * enterGlint * 1.15;

  fragColor = vec4(finalCol, totalAlpha * introFade * smoothstep(0.0, 0.14, uVis));
}
`;

const TITLE_SILK_FRAG = /* glsl */ `
in vec2 vUv;
in vec2 vScreenUv;

uniform sampler2D uTex;
uniform float uTime;
uniform float uVis;
uniform float uIntroMode;
uniform float uAudioLevel;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.04 + vec2(0.15, -0.22);
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uVis <= 0.005) discard;
  vec2 aDx = dFdx(vUv);
  vec2 aDy = dFdy(vUv);

  float revealMask = 1.0;
  if (uIntroMode > 0.5) {
    float inkNoise = fbm3(vUv * vec2(10.0, 3.5)) * 0.14;
    float front = uVis * 1.18;
    float edgeCoord = (1.0 - vUv.x) + inkNoise;
    if (edgeCoord > front) discard;
    revealMask = 1.0 - smoothstep(front - 0.12, front, edgeCoord) * 0.7;
  } else {
    float enterFront = uVis * 1.12;
    if (vUv.x > enterFront) discard;
    revealMask = 1.0 - smoothstep(enterFront - 0.10, enterFront, vUv.x);
  }

  vec4 tex = (
    texture(uTex, clamp(vUv + aDx *  0.125 + aDy *  0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(vUv + aDx * -0.125 + aDy * -0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(vUv + aDx *  0.375 + aDy * -0.125, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(vUv + aDx * -0.375 + aDy *  0.125, 0.0, 1.0), -1.0)
  ) * 0.25;
  vec3 straightRgb = tex.a > 0.004 ? min(tex.rgb / tex.a, vec3(1.0)) : vec3(0.0);

  float totalAlpha = clamp(tex.a, 0.0, 1.0);
  if (totalAlpha < 0.004) discard;

  float silkBreath = fbm3(vec2(vUv.x * 4.5 - uTime * 0.18, vUv.y * 2.2 - uTime * 0.22));
  vec3 baseLacquer = mix(straightRgb * 0.90, mix(straightRgb, vec3(1.0, 0.96, 0.88), 0.24), smoothstep(0.18, 0.86, vUv.y));
  baseLacquer += mix(uAccentA, vec3(1.0, 0.97, 0.90), 0.35) * (silkBreath * 0.10 + uAudioLevel * 0.12);

  fragColor = vec4(baseLacquer, totalAlpha * revealMask * smoothstep(0.0, 0.14, uVis));
}
`;

const TYPO_FRAG = /* glsl */ `
in vec2 vUv;
in vec2 vScreenUv;

uniform sampler2D uTex;
uniform float uTime;
uniform float uVis;
uniform float uSide;
uniform float uAirPressure;
uniform float uAudioLevel;
uniform vec4 uFeaturedBoxes[4];
uniform vec4 uSealedBoxes[8];
uniform vec4 uActiveBoxes[12];
uniform vec2 uCharCenter;
uniform vec3 uAccentA;
uniform vec3 uAccentB;
uniform vec4 uHoverBox;
uniform float uTabFade;
uniform float uTabShiftY;
uniform float uTabHeaderCut;
uniform float uSoftFade;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.04 + vec2(0.13, -0.27);
    a *= 0.5;
  }
  return v;
}

float inRect(vec2 uv, vec4 box) {
  return step(box.x, uv.x) * step(uv.x, box.z) * step(box.y, uv.y) * step(uv.y, box.w);
}

void main() {
  if (uVis <= 0.005) discard;

  // Compute screen-space UV footprint in uniform control flow for true 4x Rotated Grid Super-Sampling (RGSS)
  vec2 uvDx = dFdx(vUv);
  vec2 uvDy = dFdy(vUv);

  float tabAnimating = step(0.001, (1.0 - uTabFade) + abs(uTabShiftY));
  float isHeaderTab = step(uTabHeaderCut, vUv.y);
  float contentFade = 1.0;
  vec2 sampleUv = vUv;

  if (tabAnimating > 0.5) {
    float wipeMask = smoothstep(
      clamp((1.0 - uTabFade) * 1.15 - 0.15, 0.0, 1.0),
      clamp((1.0 - uTabFade) * 1.15 + 0.25, 0.01, 1.25),
      1.0 - vUv.x * 0.45 + 0.45
    );
    contentFade = mix(uTabFade * mix(0.35, 1.0, wipeMask), 1.0, isHeaderTab);
    if (contentFade <= 0.005) discard;
    if (isHeaderTab < 0.5) {
      sampleUv.y = clamp(sampleUv.y - uTabShiftY, 0.0, uTabHeaderCut - 0.002);
    }
  }

  float chromaSplit = uAirPressure * 0.0028;
  // 4-tap Rotated Grid Super-Sampling (RGSS) at -1.0 LOD bias in premultiplied alpha:
  // avoids blurry 2x2 box-filtered mip levels while delivering crisp, smooth, zero-halo 1080p typography!
  vec4 tex = (
    texture(uTex, clamp(sampleUv + uvDx *  0.125 + uvDy *  0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + uvDx * -0.125 + uvDy * -0.375, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + uvDx *  0.375 + uvDy * -0.125, 0.0, 1.0), -1.0) +
    texture(uTex, clamp(sampleUv + uvDx * -0.375 + uvDy *  0.125, 0.0, 1.0), -1.0)
  ) * 0.25;
  if (chromaSplit > 0.0005) {
    vec4 texUp = textureLod(uTex, clamp(sampleUv + vec2(chromaSplit, chromaSplit * 0.8), 0.0, 1.0), 0.0);
    vec4 texDn = textureLod(uTex, clamp(sampleUv - vec2(chromaSplit, chromaSplit * 0.8), 0.0, 1.0), 0.0);
    tex.r = max(tex.r, texUp.r);
    tex.b = max(tex.b, texDn.b);
    tex.a = max(tex.a, max(texUp.a, texDn.a) * 0.45);
  }

  float totalAlpha = clamp(tex.a, 0.0, 1.0);
  if (totalAlpha < 0.004) discard;
  vec3 straightRgb = min(tex.rgb / max(tex.a, 0.004), vec3(1.0));

  float isFeatured = 0.0;
  for (int i = 0; i < 4; i++) {
    if (uFeaturedBoxes[i].z > uFeaturedBoxes[i].x) {
      isFeatured = max(isFeatured, inRect(sampleUv, uFeaturedBoxes[i]));
    }
  }

  float isSealed = 0.0;
  for (int i = 0; i < 8; i++) {
    if (uSealedBoxes[i].z > uSealedBoxes[i].x) {
      isSealed = max(isSealed, inRect(sampleUv, uSealedBoxes[i]));
    }
  }

  float isActiveBtn = 0.0;
  vec4 activeBox = vec4(0.0, 0.0, 1.0, 1.0);
  for (int i = 0; i < 12; i++) {
    if (uActiveBoxes[i].z > uActiveBoxes[i].x) {
      float hitAct = inRect(sampleUv, uActiveBoxes[i]);
      if (hitAct > 0.5) {
        isActiveBtn = 1.0;
        activeBox = uActiveBoxes[i];
      }
    }
  }

  float enterGlint = 0.0;
  float softRevealAlpha = 1.0;
  if (uSoftFade > 0.5) {
    // Smooth editorial top-to-bottom unveil (never slices corporate text diagonally!)
    float topDown = 1.0 - vUv.y;
    softRevealAlpha = smoothstep(topDown * 0.45, topDown * 0.45 + 0.55, uVis);
    if (softRevealAlpha <= 0.005) discard;
  } else {
    float dir = uSide < 0.0 ? (1.0 - vUv.x) : vUv.x;
    float enterCoord = dir * 0.55 + (1.0 - vUv.y) * 0.45;
    float enterThresh = uVis * 1.15;
    if (enterCoord > enterThresh) discard;
    enterGlint = exp(-abs(enterCoord - enterThresh) * 28.0) * (1.0 - smoothstep(0.88, 1.0, uVis));
  }

  vec2 sp = vScreenUv;
  float cWave1 = sin(sp.x * 13.0 + cos(sp.y * 9.0 - uTime * 0.75) * 1.6 - uTime * 0.55);
  float cWave2 = cos(sp.y * 14.0 - sin(sp.x * 8.0 + uTime * 0.60) * 1.5 + uTime * 0.45);
  float causticNet = pow(max(clamp(1.0 - abs(cWave1 + cWave2) * 0.48, 0.0, 1.0), 1e-4), 4.0);

  float distToChar = length((sp - uCharCenter) * vec2(1.4, 1.0));
  float charWarmth = exp(-distToChar * distToChar * 2.2);

  float inHover = inRect(sampleUv, uHoverBox);

  float rawLuma = dot(straightRgb, vec3(0.299, 0.587, 0.114));
  float isWhiteGlyph = smoothstep(0.74, 0.94, rawLuma);
  vec3 ivorySculpt = mix(vec3(0.86, 0.83, 0.80), vec3(0.97, 0.94, 0.89), smoothstep(0.12, 0.88, vUv.y));
  vec3 sculptedBase = mix(straightRgb, ivorySculpt, isWhiteGlyph * 0.62);

  vec3 stageGlow = mix(uAccentA, uAccentB, 0.35 + 0.30 * sin(sp.x * 3.5 + uTime * 0.40));
  float silkFlow = fbm3(sp * vec2(5.5, 7.0) + vec2(0.0, -uTime * 0.18));

  vec3 textCol = sculptedBase;
  textCol += stageGlow * (causticNet * (0.12 + uAudioLevel * 0.20) + silkFlow * 0.06 + charWarmth * 0.07);

  if (isFeatured > 0.5) {
    float talismanFlow = fbm3(sampleUv * vec2(9.0, 14.0) + vec2(0.0, -uTime * 0.65));
    vec3 ofudaCol = mix(uAccentA * 1.06, mix(vec3(1.0, 0.96, 0.86), uAccentB, 0.28) * 1.18, talismanFlow);
    textCol = mix(textCol, ofudaCol, 0.45);
  }

  if (isSealed > 0.5) {
    float sealWave = 0.5 + 0.5 * sin(sampleUv.x * 32.0 - uTime * 1.5);
    textCol = mix(textCol, mix(uAccentB, vec3(0.557, 0.518, 0.722), sealWave) * 0.90, 0.44);
  }

  if (isActiveBtn > 0.5) {
    // Ultra-lightweight anodized metallic-silk gradient + clean diagonal specular sweep (0 extra texture taps)
    vec2 loc = clamp((sampleUv - activeBox.xy) / max(activeBox.zw - activeBox.xy, vec2(0.0001)), 0.0, 1.0);
    vec3 foilLow = mix(uAccentB, uAccentA, 0.45) * 1.12;
    vec3 foilMid = mix(uAccentA, vec3(1.0, 0.96, 0.90), 0.32) * 1.18;
    vec3 foilTop = vec3(1.0, 0.98, 0.94);
    vec3 foilGrad = mix(foilLow, foilMid, smoothstep(0.08, 0.62, loc.y));
    foilGrad = mix(foilGrad, foilTop, smoothstep(0.58, 0.96, loc.y) * 0.68);
    float sweep = fract(uTime * 0.24 + activeBox.y * 1.9 + activeBox.x * 0.7) * 2.8 - 0.6;
    float diag = loc.x * 0.78 + (1.0 - loc.y) * 0.22;
    float glint = exp(-pow((diag - sweep) * 7.2, 2.0)) * 0.48;
    textCol = foilGrad + vec3(1.0, 0.98, 0.95) * glint;
  }

  textCol = mix(textCol, mix(uAccentA, vec3(1.0, 0.97, 0.92), 0.35) * 1.18, inHover * 0.72);
  textCol += mix(uAccentA, uAccentB, 0.5) * enterGlint * 1.05;

  fragColor = vec4(textCol, totalAlpha * contentFade * softRevealAlpha * smoothstep(0.0, 0.14, uVis));
}
`;


const VIDEO_SLATE_FRAG = /* glsl */ `
in vec2 vUv;

uniform sampler2D uTex;
uniform float uTime;
uniform float uOpacity;
uniform float uHover;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

void main() {
  if (uOpacity <= 0.01) discard;
  vec4 tex = texture(uTex, vUv, 0.0);

  float glassTilt = smoothstep(0.0, 1.0, (1.0 - vUv.x) * 0.45 + vUv.y * 0.55);
  float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float hoverRim = (1.0 - smoothstep(0.0, 0.06, edgeDist)) * uHover * 0.22;

  vec3 col = tex.rgb;
  col += mix(uAccentA, vec3(1.0, 0.98, 0.92), 0.50) * (glassTilt * (0.025 + uHover * 0.065) + hoverRim);

  fragColor = vec4(col, uOpacity);
}
`;

// Bespoke Liquid-Mercury & Smoked-Crystal Architectural Wordmark Shader
// (Pure alpha-sampled 4K AA, 2-stage domain-warped molten platinum reflections, thin-film pearl prism, razor-milled bevel, zero muddy shadow!)
const AGENCY_PORTAL_GATE_FRAG = /* glsl */ `
in vec2 vUv;

uniform sampler2D uTex;
uniform float uVis;
uniform float uGlow;
uniform float uTrailFactor;
uniform float uImpact;
uniform float uTime;
uniform float uExtrude;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21a(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise2a(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21a(i), hash21a(i + vec2(1.0, 0.0)), u.x),
    mix(hash21a(i + vec2(0.0, 1.0)), hash21a(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbmLogo(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise2a(p);
    p = mat2(0.80, 0.60, -0.60, 0.80) * p * 2.04;
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uVis <= 0.005) discard;

  // Sample strictly from pure straight alpha on the 3600x1240 ultra-HD canvas (zero premultiplied fringe, zero pixelation!)
  float edgePad =
    smoothstep(0.0, 0.015, vUv.x) * (1.0 - smoothstep(0.985, 1.0, vUv.x)) *
    smoothstep(0.0, 0.015, vUv.y) * (1.0 - smoothstep(0.985, 1.0, vUv.y));
  float a = clamp(texture(uTex, vUv, 0.0).a * edgePad, 0.0, 1.0);

  // Tight, razor-clean 6-layer anodized obsidian architectural back-plate (NO blurry gray drop-shadow smudge!)
  float depthAlpha = 0.0;
  float depthPos = 0.0;
  float creaseLip = 0.0;
  if (uExtrude > 0.05 && a < 0.995) {
    float stepY = 0.0017 * uExtrude;
    float stepX = 0.00028 * uExtrude;
    for (int i = 1; i <= 6; i++) {
      float fi = float(i);
      vec2 suv = clamp(vUv + vec2(-stepX * fi, stepY * fi), 0.0, 1.0);
      float sa = texture(uTex, suv, 0.0).a * edgePad;
      if (sa > depthAlpha) {
        depthAlpha = sa;
        depthPos = fi / 6.0;
      }
      if (i == 1) creaseLip = sa;
    }
  }

  float underAlpha = clamp(depthAlpha * 0.96, 0.0, 1.0);
  float baseAlpha = clamp(a + underAlpha * (1.0 - a), 0.0, 1.0);

  // True Silky Studio Compressed-Air / Vapor Puff peeling off the letter contours (~1.65s after slam, ZERO ghosted letter outlines!)
  float blastP = 1.0 - clamp(uImpact, 0.0, 1.0);
  float airAlpha = 0.0;
  vec3 airCol = vec3(0.0);
  if (uImpact > 0.004 && uExtrude > 0.5 && a < 0.995) {
    float travel = pow(blastP, 0.52);
    float airEnv = smoothstep(0.0, 0.06, blastP) * pow(1.0 - blastP, 1.45);

    // Per-pixel golden-angle spiral jitter (interleaved gradient noise) eliminates ALL stepped ghost outlines!
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec2 centerDelta = vec2((vUv.x - 0.5) * 1.15, (vUv.y - 0.5) * 0.60);
    vec2 radialOut = length(centerDelta) > 0.001 ? normalize(centerDelta) : vec2(0.0, 1.0);
    vec2 airCoord = vec2(vUv.x * 8.5, vUv.y * 4.8);
    vec2 curlFlow = vec2(
      fbmLogo(airCoord + vec2(blastP * 1.6, -blastP * 1.0)) - 0.5,
      fbmLogo(airCoord + vec2(4.1 - blastP * 1.3, 1.9 + blastP * 1.4)) - 0.5
    );

    // Smooth outward-drifting Gaussian air envelope sampled over a jittered 12-tap Vogel disk (pure weighted average, NEVER max!)
    vec2 aspectScale = vec2(0.0095, 0.0265);
    vec2 driftBack = (radialOut * (0.65 + 1.85 * travel) + curlFlow * (1.15 * travel) + vec2(0.0, -0.45 * blastP)) * aspectScale;
    float blurRad = 0.55 + 2.35 * travel;
    float avgPlume = 0.0;
    float weightSum = 0.0;
    for (int k = 0; k < 12; k++) {
      float fk = float(k);
      float r = sqrt((fk + 0.5) / 12.0) * blurRad;
      float ang = fk * 2.3999632 + ign * 6.2831853;
      float w = exp(-r * r / max(blurRad * blurRad * 0.62, 0.05));
      vec2 tapUv = clamp(vUv - driftBack + vec2(cos(ang), sin(ang)) * r * aspectScale, 0.0, 1.0);
      avgPlume += texture(uTex, tapUv, 0.0).a * w;
      weightSum += w;
    }
    avgPlume /= max(weightSum, 1e-4);

    // Soft billowing curl-warped vapor wisps break up the silhouette into authentic fine studio mist
    float wisp1 = fbmLogo(airCoord * 1.55 - radialOut * (blastP * 2.8) + curlFlow * 2.4);
    float wisp2 = fbmLogo(airCoord * 2.85 + vec2(-blastP * 2.1, blastP * 1.7) + wisp1 * 1.9);
    float vaporMask = smoothstep(0.24, 0.86, wisp1 * 0.62 + wisp2 * 0.38);

    float exteriorMask = (1.0 - a)
      * smoothstep(0.02, 0.09, vUv.x) * (1.0 - smoothstep(0.91, 0.98, vUv.x))
      * smoothstep(0.03, 0.11, vUv.y) * (1.0 - smoothstep(0.89, 0.97, vUv.y));

    float softEdge = smoothstep(0.04, 0.64, avgPlume);
    airAlpha = clamp(softEdge * (0.28 + 0.72 * vaporMask) * airEnv * exteriorMask * 0.36, 0.0, 0.32);

    vec3 mistBase = vec3(0.76, 0.80, 0.88);
    vec3 mistAccent = mix(uAccentB, uAccentA, smoothstep(0.25, 0.78, wisp1));
    airCol = mix(mistBase, mistAccent, 0.32 + 0.22 * wisp2);
  }

  float outAlpha = clamp(baseAlpha + airAlpha * (1.0 - baseAlpha), 0.0, 1.0);
  if (outAlpha < 0.006) discard;

  // Ultra-tight 1.8-texel precision-milled chamfer normal (crisp surgical metal edge, zero thick blurry halo!)
  vec2 eps = vec2(0.00055, 0.00155);
  float aL = texture(uTex, clamp(vUv - vec2(eps.x, 0.0), 0.0, 1.0), 0.0).a * edgePad;
  float aR = texture(uTex, clamp(vUv + vec2(eps.x, 0.0), 0.0, 1.0), 0.0).a * edgePad;
  float aD = texture(uTex, clamp(vUv - vec2(0.0, eps.y), 0.0, 1.0), 0.0).a * edgePad;
  float aU = texture(uTex, clamp(vUv + vec2(0.0, eps.y), 0.0, 1.0), 0.0).a * edgePad;
  vec2 grad = vec2(aL - aR, aD - aU);
  float gradLen = length(grad);
  float bevelMask = smoothstep(0.04, 0.52, gradLen) * a;
  vec2 n2 = gradLen > 0.002 ? (grad / gradLen) : vec2(0.0, 1.0);
  float topRim = pow(max(dot(n2, normalize(vec2(-0.42, 0.91))), 0.0), 1.4) * bevelMask;
  float botRim = pow(max(dot(n2, normalize(vec2(0.48, -0.88))), 0.0), 1.6) * bevelMask;

  // Two-stage domain-warped liquid-mercury & smoked optical crystal environment reflection (zero zebra scanlines!)
  vec2 p = vec2(vUv.x * 5.2, vUv.y * 2.6);
  float tSlow = uTime * 0.14;
  vec2 q = vec2(
    fbmLogo(p + vec2(tSlow * 0.65, -tSlow * 0.35)),
    fbmLogo(p + vec2(4.3 - tSlow * 0.45, 1.7 + tSlow * 0.55))
  );
  float fluid = fbmLogo(p + 2.1 * q + vec2(-tSlow * 0.4, tSlow * 0.25));

  // Real studio-chrome environment curve: dark anodized trough directly adjacent to bright liquid-platinum ridge!
  float envCoord = vUv.y * 1.15 + (fluid - 0.5) * 0.52 + (q.x - 0.5) * 0.22;
  float darkDip = exp(-pow((envCoord - 0.43) * 6.8, 2.0));
  float brightCrest = exp(-pow((envCoord - 0.58) * 7.5, 2.0));
  float upperSky = smoothstep(0.46, 0.88, envCoord);

  vec3 obsidianSteel = vec3(0.14, 0.14, 0.21);
  vec3 satinSilver = vec3(0.76, 0.77, 0.84);
  vec3 liquidPlatinum = vec3(0.99, 0.98, 0.96);

  vec3 faceCol = mix(obsidianSteel * 1.45, satinSilver, upperSky);
  faceCol = mix(faceCol, obsidianSteel * 0.78, darkDip * 0.72);
  faceCol = mix(faceCol, liquidPlatinum, brightCrest * 0.88);

  // Subtle thin-film optical pearl prism refraction woven organically along fluid mercury ridges
  float filmPhase = fluid * 1.15 + q.y * 0.55 + vUv.x * 0.35 - tSlow * 0.25;
  vec3 thinFilm = 0.5 + 0.5 * cos(6.28318 * (filmPhase + vec3(0.0, 0.16, 0.34)));
  vec3 accentPrism = mix(uAccentA, uAccentB, smoothstep(0.20, 0.80, q.x));
  vec3 pearlColor = mix(accentPrism, thinFilm, 0.42);
  float crestBand = clamp(brightCrest * 0.75 + smoothstep(0.56, 0.84, fluid) * 0.45, 0.0, 1.0);
  faceCol = mix(faceCol, faceCol * 0.72 + pearlColor * 0.62, crestBand * 0.38);

  // High-contrast diagonal studio softbox reflection sweep + crisp slam kinetic flash (~0.75s) while air mist lingers
  float flashP = clamp(blastP * 2.15, 0.0, 1.0);
  float settleEnv = uImpact > 0.004 && flashP < 0.999 ? sin(flashP * 3.14159265) : 0.0;
  float impactSweep = mix(-0.32, 1.32, flashP);
  float impactD = (vUv.x - impactSweep) + (vUv.y - 0.5) * 0.32;
  float impactFlash = exp(-impactD * impactD * 22.0) * settleEnv;

  float idleSweep = mix(-0.45, 1.45, fract(uTime * 0.085));
  float idleD = (vUv.x - idleSweep) + (vUv.y - 0.5) * 0.36;
  float idleBright = exp(-idleD * idleD * 34.0) * 0.36;
  float idleShadow = exp(-pow((idleD + 0.075) * 26.0, 2.0)) * 0.22;

  faceCol *= (1.0 - idleShadow);
  faceCol += mix(liquidPlatinum, uAccentA, 0.22) * (idleBright + impactFlash * 0.72);
  // Crisp precision-milled chamfer catch-light & chromatic back-rim
  faceCol += mix(liquidPlatinum, pearlColor, 0.28) * topRim * (0.62 + settleEnv * 0.65);
  faceCol += mix(uAccentB, pearlColor, 0.45) * botRim * 0.52;
  faceCol = mix(faceCol, mix(uAccentA, uAccentB, 0.40), clamp(uTrailFactor * 0.72, 0.0, 0.72));
  faceCol = clamp(faceCol, 0.0, 1.0);

  // Razor-clean dark anodized obsidian extrusion with subtle glowing crease lip (zero blurry gray cloud!)
  vec3 wallTop = mix(vec3(0.16, 0.16, 0.24), accentPrism * 0.42, 0.40);
  vec3 wallBot = vec3(0.03, 0.03, 0.055);
  vec3 underCol = mix(wallTop, wallBot, smoothstep(0.08, 0.94, depthPos));
  underCol += pearlColor * creaseLip * (1.0 - a) * 0.30;

  vec3 solidCol = mix(underCol, faceCol, a);
  vec3 finalCol = (solidCol * baseAlpha + airCol * airAlpha * (1.0 - baseAlpha)) / max(outAlpha, 1e-4);
  fragColor = vec4(clamp(finalCol, 0.0, 1.0), clamp(outAlpha * uVis, 0.0, 1.0));
}
`;

// Optional Ethereal Agency Backdrop Art-Echo Shader (Desktop Agency Only — Soft Organic Dissolve into Obsidian Silk)
const AGENCY_ECHO_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const AGENCY_ECHO_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;

uniform sampler2D uTex;
uniform float uTime;
uniform float uOpacity;
uniform float uSeed;
uniform float uHasAlpha;
uniform vec2 uCoverScale;
uniform vec2 uCoverOffset;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21e(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2e(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21e(i), hash21e(i + vec2(1.0, 0.0)), u.x),
    mix(hash21e(i + vec2(0.0, 1.0)), hash21e(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbmEcho(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise2e(p);
    p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.02;
    a *= 0.5;
  }
  return v;
}

void main() {
  if (uOpacity <= 0.002) discard;

  float mist = fbmEcho(vUv * 2.8 + vec2(uSeed * 1.9, -uTime * 0.045));
  float mist2 = fbmEcho(vUv * 4.8 - vec2(uTime * 0.032, uSeed * 1.4));

  // Subtle asynchronous hazy glitch pulse (soft memory-interference micro-slips & chromatic mist)
  float gTick = floor(uTime * 0.55 + uSeed * 1.9);
  float gFrac = fract(uTime * 0.55 + uSeed * 1.9);
  float gTrigger = step(0.68, hash21e(vec2(gTick, uSeed * 3.17)));
  float gEnv = gTrigger * smoothstep(0.0, 0.18, gFrac) * (1.0 - smoothstep(0.24, 0.62, gFrac));
  float bandY = floor(vUv.y * 16.0 + mist * 2.2);
  float bandRand = hash21e(vec2(bandY, gTick + uSeed));
  float bandMask = smoothstep(0.58, 0.96, bandRand);
  float hazySlip = (bandRand - 0.5) * 0.044 * bandMask * gEnv;
  float hazyBlur = 1.05 + 0.65 * gEnv * bandMask;

  // Aspect-safe UV mapping with gentle silk-drift + hazy glitch displacement
  vec2 baseUv = (vUv - 0.5) * uCoverScale + 0.5 + uCoverOffset;
  vec2 driftUv = clamp(baseUv + vec2((mist - 0.5) * 0.022 + hazySlip, (mist2 - 0.5) * 0.018), 0.005, 0.995);
  float chromaShift = 0.0035 + 0.0105 * gEnv * (0.45 + 0.55 * bandMask);
  vec4 texCenter = texture(uTex, driftUv, hazyBlur);
  float rCh = texture(uTex, clamp(driftUv + vec2(chromaShift, 0.0), 0.005, 0.995), hazyBlur + 0.18).r;
  float bCh = texture(uTex, clamp(driftUv - vec2(chromaShift, 0.0), 0.005, 0.995), hazyBlur + 0.18).b;
  vec4 tex = vec4(rCh, texCenter.g, bCh, texCenter.a);

  // Soft borderless dissolve with clean center window for BOTH opaque photos and transparent cutouts:
  vec2 centered = (vUv - 0.5) * 2.0;
  float edgeX = smoothstep(0.0, 0.36, vUv.x) * (1.0 - smoothstep(0.64, 1.0, vUv.x));
  float edgeY = smoothstep(0.0, 0.34, vUv.y) * (1.0 - smoothstep(0.66, 1.0, vUv.y));
  float radialSoft = 1.0 - smoothstep(0.20, 0.92, length(centered * vec2(0.96, 0.96)) + (mist - 0.5) * 0.38);
  float opaqueEdgeMask = pow(max(edgeX * edgeY, 1e-4), 0.96) * radialSoft;

  float cutEdgeSoft =
    smoothstep(0.0, 0.22, vUv.x) * (1.0 - smoothstep(0.78, 1.0, vUv.x)) *
    smoothstep(0.04, 0.32, vUv.y) * (1.0 - smoothstep(0.78, 1.0, vUv.y));
  float cutoutMask = tex.a * cutEdgeSoft * (0.55 + 0.45 * radialSoft);

  float luma = dot(tex.rgb, vec3(0.299, 0.587, 0.114));
  // Gentle dark-floor absorption melts opaque photo backgrounds into obsidian without harsh cutouts
  float darkFloorMelt = mix(smoothstep(0.08, 0.42, luma), 1.0, uHasAlpha);
  float scanHaze = 1.0 - 0.16 * gEnv * (0.5 + 0.5 * sin(vUv.y * 95.0 + uTime * 9.0));
  float mistVeil = (0.56 + 0.44 * smoothstep(0.20, 0.86, mist * 0.60 + mist2 * 0.40 + 0.12)) * scanHaze;
  float mask = mix(opaqueEdgeMask, cutoutMask, uHasAlpha) * darkFloorMelt * mistVeil;
  if (mask <= 0.004) discard;

  // Moody obsidian-silk wash — clearly readable yet softly recessed into the dark backdrop
  vec3 mono = vec3(luma * 0.88);
  vec3 graded = mix(mono, tex.rgb * 0.90, 0.34);
  vec3 stageWash = mix(uAccentA, uAccentB, smoothstep(0.12, 0.88, vUv.y));
  float glitchGlow = gEnv * bandMask * 0.16;
  vec3 col = mix(vec3(0.026, 0.026, 0.040), graded * 0.82 + stageWash * (0.16 + luma * 0.22 + glitchGlow), 0.81);

  float outA = clamp(mask * uOpacity, 0.0, 0.29);
  fragColor = vec4(col, outA);
}
`;

// Luxury Dark-Obsidian Gallery Atmosphere Behind Agency Wordmark
// (Zero horizontal gray streak, zero snow/dust motes — rich asymmetric deep-tinted velvet aura & organic flowing dark-glass silk threads!)
const AGENCY_FX_FRAG = /* glsl */ `
in vec2 vUv;

uniform vec2 uResolution;
uniform vec2 uTitleUv;
uniform float uTime;
uniform float uWarp;
uniform float uImpact;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21fx(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise2fx(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21fx(i), hash21fx(i + vec2(1.0, 0.0)), u.x),
    mix(hash21fx(i + vec2(0.0, 1.0)), hash21fx(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbmFx(vec2 p) {
  float v = noise2fx(p) * 0.64;
  p = mat2(0.80, 0.60, -0.60, 0.80) * p * 2.05;
  v += noise2fx(p) * 0.36;
  return v;
}

void main() {
  float ambientVis = clamp(uWarp, 0.0, 1.0);
  if (ambientVis <= 0.004) discard;

  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 d = (vUv - uTitleUv) * vec2(aspect, 1.0);

  // Early bounding-envelope discard skips ~70% of full-screen pixels BEFORE running any noise!
  float outerEnv = exp(-dot(d * vec2(1.08, 2.35), d * vec2(1.08, 2.35)) * 1.45);
  if (outerEnv * ambientVis < 0.012) discard;

  float tS = uTime * 0.12;

  // 1) Rich Asymmetric Velvet Studio Backlight (deeply saturated accent pools — zero muddy white/gray wash!)
  vec2 poolAPos = vec2(-0.26 + sin(tS * 0.72) * 0.06, 0.04 + cos(tS * 0.58) * 0.03);
  vec2 poolBPos = vec2(0.28 + cos(tS * 0.64) * 0.06, -0.03 + sin(tS * 0.52) * 0.03);
  vec2 dA = (d - poolAPos) * vec2(1.45, 2.75);
  vec2 dB = (d - poolBPos) * vec2(1.38, 2.65);
  float poolA = exp(-dot(dA, dA) * 2.1);
  float poolB = exp(-dot(dB, dB) * 2.1);

  // 2) Flowing Organic Silk-Aurora Caustic Threads curving gracefully through the dark gallery space (no straight bars!)
  vec2 wQ = vec2(
    fbmFx(d * vec2(2.6, 3.8) + vec2(tS * 0.42, -tS * 0.25)),
    fbmFx(d * vec2(2.4, 3.4) + vec2(4.7 - tS * 0.34, 1.9 + tS * 0.30))
  );
  float silkField = fbmFx(d * vec2(3.6, 4.8) + (wQ - 0.5) * 2.15 + vec2(-tS * 0.28, tS * 0.22));
  float ridgeA = pow(max(1.0 - abs(silkField * 2.0 - 1.0), 0.0), 4.5);
  float ridgeB = pow(max(1.0 - abs(fract(silkField * 2.4 + wQ.x * 0.45) * 2.0 - 1.0), 0.0), 5.2);
  float centerQuiet = mix(0.28, 1.0, smoothstep(0.06, 0.34, length(d * vec2(0.95, 2.2))));
  float silkCaustics = (ridgeA * 0.68 + ridgeB * 0.32) * outerEnv * centerQuiet;

  // Strictly deep-tinted palette (never desaturated flat gray!)
  vec3 richA = mix(uAccentA, uAccentA * vec3(1.08, 0.92, 0.88), 0.35);
  vec3 richB = mix(uAccentB, vec3(0.46, 0.42, 0.78), 0.28);
  vec3 col =
    richA * (poolA * 0.16 + silkCaustics * 0.22 * smoothstep(-0.35, 0.35, -d.x + (wQ.x - 0.5) * 0.3)) +
    richB * (poolB * 0.18 + silkCaustics * 0.24 * smoothstep(-0.35, 0.35, d.x + (wQ.y - 0.5) * 0.3));

  float a = (poolA * 0.15 + poolB * 0.16 + silkCaustics * 0.22) * ambientVis;

  // 16-bit micro-dither eliminates 8-bit gradient banding on dark obsidian backdrops
  float dither = (hash21fx(gl_FragCoord.xy + fract(uTime) * 19.0) - 0.5) / 255.0;
  col = max(col * ambientVis + dither, 0.0);

  a = clamp(a, 0.0, 0.32);
  if (a < 0.004) discard;
  fragColor = vec4(col, a);
}
`;

// Autonomous Full-Frame 3D Domain-Warped Obsidian Silk-Wave Canvas for Agency Mode
// (Zero mouse-chasing, zero single blob — calm, slow organic billowing dark-silk folds!)
const AGENCY_STAGE_VERT = /* glsl */ `
uniform float uTime;
uniform float uStage;
uniform float uAudioLevel;

out vec3 vWorldPos;
out vec2 vPlaneUv;

float organicSilkHeight(vec2 xz, float t, float st, float audio) {
  float slowT = t * 0.22;
  float warpX = sin(xz.y * 0.19 - slowT * 0.75 + st * 0.65) * 1.45;
  float warpZ = cos(xz.x * 0.17 + slowT * 0.62 - st * 0.50) * 1.35;
  vec2 p = xz + vec2(warpX, warpZ);

  float fold1 = sin(p.x * 0.23 + p.y * 0.17 - slowT * 1.15 + st * 0.90) * 0.46;
  float fold2 = cos(p.x * 0.15 - p.y * 0.26 + slowT * 0.85 - st * 0.60) * 0.38;
  float fold3 = sin((p.x * 0.36 - p.y * 0.31) + slowT * 1.35) * (0.14 + audio * 0.12);
  return fold1 + fold2 + fold3;
}

void main() {
  vPlaneUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  wp.y += organicSilkHeight(wp.xz, uTime, uStage, uAudioLevel);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const AGENCY_STAGE_FRAG = /* glsl */ `
in vec3 vWorldPos;
in vec2 vPlaneUv;

uniform float uTime;
uniform float uStage;
uniform float uVis;
uniform float uAudioLevel;
uniform vec2 uFocusXZ;
uniform vec3 uColA;
uniform vec3 uColB;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm2(vec2 p) {
  float v = noise(p) * 0.65;
  v += noise(p * 2.08 + vec2(1.7, -2.3)) * 0.35;
  return v;
}

void main() {
  if (uVis <= 0.005) discard;

  vec2 xz = vWorldPos.xz;
  float slowT = uTime * 0.24;
  float warpX = sin(xz.y * 0.22 - slowT * 0.78 + uStage * 0.65) * 1.55;
  float warpZ = cos(xz.x * 0.20 + slowT * 0.64 - uStage * 0.50) * 1.45;
  vec2 p = xz + vec2(warpX, warpZ);

  // Single-pass exact analytical silk-fold gradients (3x less GPU ALU than finite-difference fBm!)
  float ph1 = p.x * 0.26 + p.y * 0.20 - slowT * 1.15 + uStage * 0.90;
  float ph2 = p.x * 0.18 - p.y * 0.29 + slowT * 0.88 - uStage * 0.60;
  float ph3 = p.x * 0.42 - p.y * 0.35 + slowT * 1.38;
  float amp3 = 0.18 + uAudioLevel * 0.14;

  float dHdpX = cos(ph1) * 0.1456 - sin(ph2) * 0.0828 + cos(ph3) * (0.42 * amp3);
  float dHdpZ = cos(ph1) * 0.1120 + sin(ph2) * 0.1334 - cos(ph3) * (0.35 * amp3);
  float dwZdx = -sin(xz.x * 0.20 + slowT * 0.64 - uStage * 0.50) * 0.29;
  float dwXdz =  cos(xz.y * 0.22 - slowT * 0.78 + uStage * 0.65) * 0.341;

  float mistBlend = fbm2(p * 0.22 + vec2(slowT * 0.28, -slowT * 0.22));
  float dhdx = dHdpX + dHdpZ * dwZdx + dFdx(mistBlend) * 2.2;
  float dhdz = dHdpZ + dHdpX * dwXdz + dFdy(mistBlend) * 2.2;
  vec3 N = normalize(vec3(-dhdx, 0.85, -dhdz));

  vec3 camPos = vec3(0.0, 2.25, 5.8);
  vec3 V = normalize(camPos - vWorldPos);
  float NdotV = max(dot(N, V), 0.0);
  float fresnel = pow(max(1.0 - NdotV, 1e-4), 2.4);

  // Grazing studio key lights positioned so half-vectors cleanly kiss every front-facing silk fold across the screen
  float driftAng = uTime * 0.14 + uStage * 0.85;
  vec3 L1 = normalize(vec3(0.55 * cos(driftAng) + 0.35 + uFocusXZ.x * 0.08, 0.42, -0.78));
  vec3 L2 = normalize(vec3(-0.55 * cos(driftAng) - 0.42, 0.36, -0.74));
  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);

  float crestSharp = pow(max(dot(N, H1), 1e-4), 18.0);
  float crestBroad = pow(max(dot(N, H1), 1e-4), 4.5);
  float coolRidge = pow(max(dot(N, H2), 1e-4), 10.0);
  float slopeMask = clamp(1.0 - N.y, 0.0, 1.0);

  vec3 obsidianSilk = vec3(0.011, 0.012, 0.018);
  vec3 warmTone = mix(uColA, vec3(0.96, 0.92, 0.85), 0.24);
  vec3 coolTone = mix(uColB, vec3(0.557, 0.518, 0.722), 0.32);

  vec3 col = obsidianSilk;
  col += coolTone * (fresnel * 0.26 + coolRidge * (0.34 + mistBlend * 0.16) + slopeMask * 0.18);
  col += warmTone * (crestSharp * (0.52 + uAudioLevel * 0.32) + crestBroad * (0.20 + mistBlend * 0.12) + slopeMask * mistBlend * 0.16);

  float edgeX = smoothstep(0.0, 0.14, vPlaneUv.x) * (1.0 - smoothstep(0.86, 1.0, vPlaneUv.x));
  float edgeY = smoothstep(0.0, 0.22, vPlaneUv.y) * (1.0 - smoothstep(0.84, 1.0, vPlaneUv.y));
  float distFade = 1.0 - smoothstep(12.5, 28.0, length(camPos - vWorldPos));

  float waveSignal = clamp(fresnel * 0.55 + slopeMask * 0.65 + crestSharp * 0.75 + coolRidge * 0.45, 0.0, 1.0);
  float alpha = edgeX * edgeY * distFade * (0.22 + waveSignal * 0.68) * uVis;
  if (alpha < 0.004) discard;

  fragColor = vec4(col, clamp(alpha, 0.0, 0.84));
}
`;

// Infinite-Resolution Per-Pixel Calligraphic Silk-Drapery Field for DUO Background
// (Zero polygon edges, zero twisted bow-ties — continuously morphing twin Partner A / Partner B chiffon waves with crossing resonance!)
const DUO_SPLINE_FRAG = /* glsl */ `
in vec2 vUv;

uniform vec2 uResolution;
uniform float uTime;
uniform float uStage;
uniform float uAudioLevel;
uniform float uVis;
uniform float uActivePartner;
uniform vec3 uColA;
uniform vec3 uColB;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

// Evaluates a calligraphic chiffon silk curtain: razor-silky luminous leading crest + wide trailing translucent veil
vec2 evalSilkDrapery(vec2 q, float yCurve, float slope, float skirtDir, float thickness, float veilSpread) {
  // Perpendicular distance correction for steep curve slopes (keeps ribbon thickness silky & constant!)
  float invSlope = inversesqrt(1.0 + slope * slope);
  float signedD = (q.y - yCurve) * invSlope;
  float perpD = abs(signedD);

  // Soft far-distant atmospheric blur profile using fast hardware r*sqrt(r) (zero expensive pow/log2!)
  float r = perpD / thickness;
  float crest = exp(-r * sqrt(r));

  // Asymmetric billowing chiffon veil trailing softly on one side of the curve
  float trailCoord = signedD * skirtDir;
  float skirt = smoothstep(-thickness * 2.2, thickness * 1.1, trailCoord) *
                exp(-max(trailCoord, 0.0) / veilSpread);

  return vec2(crest, skirt);
}

void main() {
  if (uVis <= 0.005) discard;

  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = (vUv - 0.5) * vec2(aspect, 1.0);
  // Early vignette discard skips corner pixels before evaluating drapery waves
  float vig = 1.0 - smoothstep(0.62, 1.48, length(p * vec2(0.52, 0.80)));
  if (vig <= 0.004) discard;

  // Ultra-slow, unhurried sweeping drapery that drifts gently out to touch the screen edges and glides back in
  // (Zero geometric shaking on voice — voice illuminates the silk radiantly without jitter!)
  float slowT = uTime * 0.11;
  float rotAng = -0.22 + sin(slowT * 0.36 + uStage * 0.72) * 0.26 + (uActivePartner - 0.5) * 0.14;
  float cR = cos(rotAng);
  float sR = sin(rotAng);
  vec2 q = mat2(cR, -sR, sR, cR) * p;

  float warpNoise = noise(q * 1.15 + vec2(slowT * 0.34, -slowT * 0.24));
  float warp = (warpNoise - 0.5) * 0.14;
  float x = q.x + warp;
  float stageMorph = uStage * 1.05;
  float edgeDriftA = sin(slowT * 0.48) * 0.18;
  float edgeDriftB = cos(slowT * 0.42) * 0.18;

  // Partner A — compute each wave angle once for both height & derivative (cuts redundant trig in half!)
  float pA0a = x * 1.18 - slowT * 0.82 + stageMorph;
  float pA0b = x * 0.62 + slowT * 0.48 - stageMorph * 0.5;
  float yA0 = sin(pA0a) * 0.28 + cos(pA0b) * 0.22 - 0.08 + edgeDriftA;
  float dyA0 = cos(pA0a) * 0.330 - sin(pA0b) * 0.136;

  float pA1a = x * 1.48 - slowT * 0.66 + stageMorph + 1.05;
  float pA1b = x * 0.52 - slowT * 0.38;
  float yA1 = sin(pA1a) * 0.24 + sin(pA1b) * 0.24 + 0.16 - edgeDriftA * 0.8;
  float dyA1 = cos(pA1a) * 0.355 + cos(pA1b) * 0.125;

  float pA2a = x * 0.92 + slowT * 0.54 - stageMorph * 0.7;
  float pA2b = x * 1.85 - slowT * 0.88;
  float yA2 = cos(pA2a) * 0.32 + sin(pA2b) * 0.07 - 0.26 + edgeDriftB * 0.7;
  float dyA2 = -sin(pA2a) * 0.294 + cos(pA2b) * 0.130;

  // Partner B — counter-sweeping outer-edge silk curtains weaving through Partner A
  float pB0a = x * 1.12 + slowT * 0.76 - stageMorph * 0.8;
  float pB0b = x * 0.68 - slowT * 0.44 + 1.4;
  float yB0 = cos(pB0a) * 0.29 + sin(pB0b) * 0.21 + 0.08 + edgeDriftB;
  float dyB0 = -sin(pB0a) * 0.325 + cos(pB0b) * 0.143;

  float pB1a = x * 1.42 + slowT * 0.60 - stageMorph + 1.8;
  float pB1b = x * 0.56 + slowT * 0.40;
  float yB1 = cos(pB1a) * 0.23 + cos(pB1b) * 0.25 - 0.18 - edgeDriftB * 0.8;
  float dyB1 = -sin(pB1a) * 0.327 - sin(pB1b) * 0.140;

  float pB2a = x * 0.88 - slowT * 0.56 + stageMorph * 0.6 + 2.5;
  float pB2b = x * 1.80 + slowT * 0.82;
  float yB2 = sin(pB2a) * 0.33 + cos(pB2b) * 0.06 + 0.28 + edgeDriftA * 0.7;
  float dyB2 = cos(pB2a) * 0.290 - sin(pB2b) * 0.108;

  // Wider blurred focal widths so the silk curtains sit gently far in the background depth
  float widthModA = 0.0165 + 0.0095 * (0.5 + 0.5 * sin(x * 1.3 - slowT * 0.55));
  float widthModB = 0.0165 + 0.0095 * (0.5 + 0.5 * cos(x * 1.2 + slowT * 0.50));

  vec2 sA0 = evalSilkDrapery(q, yA0, dyA0, -1.0, widthModA, 0.24);
  vec2 sA1 = evalSilkDrapery(q, yA1, dyA1,  1.0, widthModA * 0.90, 0.21);
  vec2 sA2 = evalSilkDrapery(q, yA2, dyA2, -1.0, widthModA * 0.82, 0.19);

  vec2 sB0 = evalSilkDrapery(q, yB0, dyB0,  1.0, widthModB, 0.24);
  vec2 sB1 = evalSilkDrapery(q, yB1, dyB1, -1.0, widthModB * 0.90, 0.21);
  vec2 sB2 = evalSilkDrapery(q, yB2, dyB2,  1.0, widthModB * 0.82, 0.19);

  float crestA = sA0.x * 1.00 + sA1.x * 0.62 + sA2.x * 0.44;
  float veilA  = sA0.y * 0.52 + sA1.y * 0.36 + sA2.y * 0.28;
  float crestB = sB0.x * 1.00 + sB1.x * 0.62 + sB2.x * 0.44;
  float veilB  = sB0.y * 0.52 + sB1.y * 0.36 + sB2.y * 0.28;

  float flowA = 0.64 + 0.36 * sin(x * 1.8 - uTime * 0.32 + warpNoise * 1.4);
  float flowB = 0.64 + 0.36 * cos(x * 1.7 + uTime * 0.28 - warpNoise * 1.4);

  float crossNode =
    exp(-abs(q.y - yA0) * 11.0) * exp(-abs(q.y - yB0) * 11.0) +
    exp(-abs(q.y - yA1) * 12.0) * exp(-abs(q.y - yB1) * 12.0) * 0.65;

  float presA = mix(1.14, 0.68, uActivePartner);
  float presB = mix(0.68, 1.14, uActivePartner);

  vec3 silkA = mix(uColA, vec3(0.95, 0.94, 0.93), 0.30);
  vec3 silkB = mix(uColB, vec3(0.95, 0.94, 0.93), 0.30);
  vec3 crossGlow = mix(mix(uColA, uColB, 0.5), vec3(0.96, 0.95, 0.94), 0.55);

  float audioLift = 1.0 + uAudioLevel * 1.20;
  vec3 col = vec3(0.0);
  col += uColA * veilA * (0.13 + uAudioLevel * 0.14) * flowA * presA;
  col += silkA * crestA * 0.24 * audioLift * flowA * presA;
  col += uColB * veilB * (0.13 + uAudioLevel * 0.14) * flowB * presB;
  col += silkB * crestB * 0.24 * audioLift * flowB * presB;
  col += crossGlow * crossNode * (0.34 + uAudioLevel * 0.52);

  float lumSignal = clamp(
    (veilA * 0.24 + crestA * 0.42) * presA +
    (veilB * 0.24 + crestB * 0.42) * presB +
    crossNode * 0.42,
    0.0,
    1.0
  );
  float alpha = lumSignal * vig * (0.56 + uAudioLevel * 0.30) * uVis;
  if (alpha < 0.003) discard;

  fragColor = vec4(col, clamp(alpha, 0.0, 0.56));
}
`;

const SPELL_BOLT_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SPELL_BOLT_FRAG = /* glsl */ `
in vec2 vUv;

uniform float uTime;
uniform float uProgress;
uniform vec3 uAccentA;
uniform vec3 uAccentB;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * noise(p);
    p = p * 2.04 + vec2(0.17, -0.23);
    a *= 0.5;
  }
  return v;
}

void main() {
  float x = vUv.x;
  float y = vUv.y - 0.5;

  float trailStretch = smoothstep(0.08, 0.46, uProgress);
  float headX = 0.84;

  float tailStart = mix(0.76, 0.02, trailStretch);
  float tailSpan = smoothstep(tailStart, min(tailStart + 0.24, headX), x) * (1.0 - smoothstep(0.85, 0.98, x));

  float swirl = (fbm3(vec2(x * 7.0 - uTime * 9.0, y * 5.0)) - 0.5) * 0.22 * (1.0 - smoothstep(0.56, 0.88, x)) * trailStretch;
  float ribbonWidth = mix(0.022, 0.13, smoothstep(tailStart, 0.80, x)) * (1.0 - smoothstep(0.84, 0.96, x));
  float dy = abs(y - swirl);
  float ribbonBody = exp(-pow(max(dy / max(ribbonWidth, 1e-3), 1e-4), 2.0) * 3.8) * tailSpan * trailStretch;

  vec2 dHead = vec2((x - headX) * mix(5.2, 3.8, trailStretch), y * mix(2.6, 5.0, trailStretch));
  float headGlow = exp(-dot(dHead, dHead) * 5.2);
  float coreStreak = exp(-abs(y - swirl * 0.4) * 40.0) * smoothstep(mix(0.74, 0.16, trailStretch), 0.85, x) * (1.0 - smoothstep(0.86, 0.97, x)) * trailStretch;

  float fadeEnv = smoothstep(0.0, 0.10, uProgress) * (1.0 - smoothstep(0.90, 1.0, uProgress));
  float alpha = clamp((ribbonBody * 0.85 + headGlow * 1.25 + coreStreak * 0.88) * fadeEnv, 0.0, 1.0);
  if (alpha < 0.01) discard;

  vec3 wisteria = vec3(0.557, 0.518, 0.722);
  vec3 tailCol = mix(uAccentB, wisteria, 0.35 + 0.35 * sin(x * 8.0 - uTime * 6.0));
  vec3 midCol = mix(tailCol, uAccentA * 1.25, smoothstep(0.25, 0.78, x));
  vec3 finalCol = mix(midCol, vec3(1.0, 0.98, 0.92) * 1.48, clamp(headGlow * 0.88 + coreStreak * 0.65, 0.0, 1.0));

  fragColor = vec4(finalCol, alpha);
}
`;

// ============================================================================
// 2. PROCEDURAL PBR TEXTURES FOR SLATE SIDES
// ============================================================================
function createThemePBRTextures(theme: MaterialTheme) {
  const size = isLowPowerDevice ? 256 : 512;
  const albedoC = document.createElement('canvas');
  albedoC.width = size;
  albedoC.height = size;
  const actx = albedoC.getContext('2d')!;

  const palette =
    theme === 'ivory-porcelain'
      ? { base: '#1d1d22', trim: '#c8c4d4' }
      : theme === 'crimson-lacquer'
      ? { base: '#150c10', trim: '#c43a3e' }
      : { base: '#0c0c11', trim: '#c8c4d4' };

  actx.fillStyle = palette.base;
  actx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 2) {
    const shade = 10 + Math.floor(Math.sin(y * 0.19) * 5 + Math.random() * 6);
    actx.fillStyle = `rgba(255, 255, 255, ${shade / 850})`;
    actx.fillRect(0, y, size, 1);
  }
  actx.strokeStyle = palette.trim;
  actx.lineWidth = 3;
  actx.strokeRect(12, 12, size - 24, size - 24);

  const mapTex = new THREE.CanvasTexture(albedoC);
  mapTex.colorSpace = THREE.SRGBColorSpace;
  mapTex.needsUpdate = true;

  const heightData = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);
  const normData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const border1 = Math.min(x, y, size - 1 - x, size - 1 - y);
      const groove = border1 > 10 && border1 < 16 ? -0.45 : 0.0;
      const grain = Math.sin(y * 0.55) * 0.06;
      heightData[idx] = groove + grain;

      const roughVal = border1 < 18 ? 48 : Math.min(220, Math.max(85, Math.round(135 + grain * 250)));
      roughData[idx * 4] = roughVal;
      roughData[idx * 4 + 1] = roughVal;
      roughData[idx * 4 + 2] = roughVal;
      roughData[idx * 4 + 3] = 255;
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(size - 1, y + 1);

      const dx = (heightData[y * size + xm] - heightData[y * size + xp]) * 2.8;
      const dy = (heightData[ym * size + x] - heightData[yp * size + x]) * 2.8;
      const dz = 1.0;
      const invLen = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);

      const p = (y * size + x) * 4;
      normData[p] = Math.round((dx * invLen * 0.5 + 0.5) * 255);
      normData[p + 1] = Math.round((dy * invLen * 0.5 + 0.5) * 255);
      normData[p + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      normData[p + 3] = 255;
    }
  }

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.needsUpdate = true;
  const normalMap = new THREE.DataTexture(normData, size, size, THREE.RGBAFormat);
  normalMap.needsUpdate = true;

  return { map: mapTex, roughnessMap, normalMap };
}

// ============================================================================
// 3. THREE.JS STAGE, MULTI-MODE STATE & MANIFEST ROSTER RESOLUTION
// ============================================================================
const webglCanvas = document.getElementById('webgl-canvas') as HTMLCanvasElement;
const live2dCanvas = document.getElementById('live2d-canvas') as HTMLCanvasElement;
const fxCanvas = document.getElementById('fx-canvas') as HTMLCanvasElement;
function computeViewportScales() {
  const rawDpr = window.devicePixelRatio || 1;
  const w = Math.max(1, window.innerWidth);
  const portrait = isPortraitViewport();
  const compact = isLowPowerDevice || portrait;
  const ultraLowEnd = isUltraLowEndMobile;
  // Soft atmospheric backgrounds cap cleanly (0.72 desktop / 0.55 phone = ~2x-4x fewer pixels shaded, visually identical soft silk!)
  const bgScale = Math.min(rawDpr, portrait ? 0.55 : compact ? 0.68 : 0.72, (portrait ? 580 : compact ? 860 : 1180) / w);
  // Crisp Retina Live2D resolution: respects Advanced Mobile Quality preset when set, otherwise full 2.0x Retina on modern phones
  const mQual = SITE_CONFIG.mobile?.quality ?? 'auto';
  const portraitCapDpr =
    mQual === 'high' ? 2.0 : mQual === 'balanced' ? 1.45 : mQual === 'saver' ? 1.15 : ultraLowEnd ? 1.50 : 2.0;
  const portraitCapW =
    mQual === 'high' ? 1080 : mQual === 'balanced' ? 820 : mQual === 'saver' ? 640 : ultraLowEnd ? 820 : 1080;
  const l2dScale = Math.min(
    rawDpr,
    portrait ? portraitCapDpr : compact ? 1.15 : 1.25,
    (portrait ? portraitCapW : compact ? 1440 : 1920) / w
  );
  // Full native-crisp UI typography resolution (zero downscaling blur on 1440p/4K/HiDPI displays, while antialias:false saves 4x MSAA fillrate!)
  const uiScale = Math.min(rawDpr, portrait ? 1.0 : compact ? 1.4 : 1.75, (portrait ? 960 : compact ? 1800 : 2880) / w);
  return { bgScale, l2dScale, uiScale };
}

const initialScales = computeViewportScales();
let bgDpr = initialScales.bgScale;
let dpr = initialScales.l2dScale;
let uiDpr = initialScales.uiScale;

const renderer = new THREE.WebGLRenderer({
  canvas: webglCanvas,
  antialias: false,
  powerPreference: 'high-performance'
});
renderer.setPixelRatio(bgDpr);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.autoClear = false;

let fxRenderer: THREE.WebGLRenderer | null = null;
let fxRendererWarmed = false;
function ensureFxRenderer(): THREE.WebGLRenderer {
  if (fxRenderer) return fxRenderer;
  // Text anti-aliasing is handled inside TYPO_FRAG via 4x RGSS + premultiplied mipmaps;
  // keeping antialias:false saves a 4x MSAA full-screen framebuffer resolve at 100-144Hz!
  fxRenderer = new THREE.WebGLRenderer({
    canvas: fxCanvas,
    alpha: true,
    antialias: false,
    powerPreference: 'high-performance'
  });
  fxRenderer.setPixelRatio(uiDpr);
  fxRenderer.setSize(window.innerWidth, window.innerHeight, true);
  fxRenderer.setClearColor(0x000000, 0);
  fxRenderer.autoClear = false;
  return fxRenderer;
}
if (isPortrait) {
  fxCanvas.style.display = 'none';
} else {
  ensureFxRenderer();
}

const maxAniso = renderer.capabilities.getMaxAnisotropy();
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const wallTexturesToPrewarm: THREE.Texture[] = [];
const allTexturesToPrewarm: THREE.Texture[] = [];

function createCrispTex(
  w: number,
  h: number,
  drawFn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  forWall = false,
  trackPrewarm = true
) {
  // 2x desktop supersampling + premultiplied mipmaps = print-smooth anti-aliased typography at 1080p/1440p/4K with zero dark edge halos
  const maxDim = Math.max(w, h);
  const targetSs = isLowPowerDevice ? 1.15 : 2.0;
  const maxTex = isLowPowerDevice ? 1600 : 3200;
  const ss = forWall ? 1.0 : Math.min(targetSs, maxTex / Math.max(1, maxDim));
  const c = document.createElement('canvas');
  c.width = Math.round(w * ss);
  c.height = Math.round(h * ss);
  const ctx = c.getContext('2d')!;
  const tex = new THREE.CanvasTexture(c);
  tex.premultiplyAlpha = true;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  if (trackPrewarm) {
    if (forWall) wallTexturesToPrewarm.push(tex);
    else allTexturesToPrewarm.push(tex);
  }
  const redraw = () => {
    ctx.setTransform(ss, 0, 0, ss, 0, 0);
    drawFn(ctx, w, h);
    tex.needsUpdate = true;
  };
  return { tex, redraw, canvas: c, ctx };
}

// Runtime Mode & Roster State (Synced from /models-manifest.json on boot)
let activeMode: SiteMode = SITE_CONFIG.mode;
let activePhase: ResolvedPhase = resolveInitialPhase();
let agencyLayer: AgencyLayer = activeMode === 'agency' ? 'hub' : 'talent';
let duoProfileView: DuoProfileView = 'shared';
let duoActiveIdx: 0 | 1 = 0;
let duoSwapPhase: 'idle' | 'out' | 'in' = 'idle';
let duoSwapTimer = 0;
let duoPendingIdx: 0 | 1 | null = null;

let resolvedTalents: TalentProfile[] = SITE_CONFIG.agency.talents.map((t) => ({
  ...t,
  modelUrl: encodeAssetPath(t.modelUrl),
  iconUrl: encodeAssetPath(t.iconUrl)
}));
let activeTalentIdx = 0;
let activeTalent: TalentProfile = resolvedTalents[0];

function getDuoPartners(): [TalentProfile, TalentProfile] {
  const a =
    resolvedTalents.find((t) => t.id === SITE_CONFIG.duo.partnerIds[0]) ?? resolvedTalents[0];
  const b =
    resolvedTalents.find((t) => t.id === SITE_CONFIG.duo.partnerIds[1] && t.id !== a.id) ??
    resolvedTalents.find((t) => t.id !== a.id) ??
    a;
  return [a, b];
}

function isHubView(): boolean {
  return activeMode === 'agency' && agencyLayer === 'hub';
}

function getActiveDuoPartner(): TalentProfile {
  const [pA, pB] = getDuoPartners();
  return duoActiveIdx === 1 ? pB : pA;
}

function getHeroDisplayNames(): { first: string; last: string; nativeFirst: string; nativeLast: string } {
  if (activeMode === 'duo') {
    const curP = getActiveDuoPartner();
    return {
      first: SITE_CONFIG.duo.unitFirst,
      last: SITE_CONFIG.duo.unitLast,
      nativeFirst: curP.nativeFirst,
      nativeLast: curP.nativeLast
    };
  }
  return {
    first: activeTalent.firstName,
    last: activeTalent.lastName,
    nativeFirst: activeTalent.nativeFirst,
    nativeLast: activeTalent.nativeLast
  };
}

function getActiveMediaConfig() {
  if (isHubView()) {
    return {
      videoTitle: SITE_CONFIG.agency.media.videoTitle,
      liveVideoTitle: SITE_CONFIG.agency.media.liveVideoTitle,
      youtubeId: SITE_CONFIG.agency.media.youtubeId,
      videoUrl: SITE_CONFIG.agency.media.videoUrl,
      voiceCues: []
    };
  }
  if (activeMode === 'duo') {
    return getActiveDuoPartner().media;
  }
  return activeTalent.media;
}

function getActiveLinks() {
  if (activeMode === 'duo') return getActiveDuoPartner().links;
  return activeTalent.links;
}

function getActiveSchedule(): ScheduleItem[] {
  if (activeMode === 'duo') return getActiveDuoPartner().schedule;
  return loadedSchedule;
}

function getActiveDebutTimestamp(): string {
  if (activeMode === 'duo') {
    const curP = getActiveDuoPartner();
    if (duoProfileView === 'member') {
      return curP?.debutTimestamp || SITE_CONFIG.duo.debutTimestamp || SITE_CONFIG.debutTimestamp;
    }
    return SITE_CONFIG.duo.debutTimestamp || SITE_CONFIG.debutTimestamp || curP?.debutTimestamp || '';
  }
  if (activeMode === 'solo') {
    return SITE_CONFIG.debutTimestamp || activeTalent?.debutTimestamp || '';
  }
  if (activeMode === 'agency') {
    return activeTalent?.debutTimestamp || SITE_CONFIG.debutTimestamp;
  }
  return SITE_CONFIG.debutTimestamp;
}

function getEffectiveCountdownTargetMs(): number {
  const now = Date.now();
  const primaryMs = Date.parse(getActiveDebutTimestamp());
  if (SITE_CONFIG.phase === 'auto') {
    return Number.isFinite(primaryMs) ? primaryMs : now;
  }
  // In forced/preview Pre-Debut mode, prefer the exact configured date if still in the future;
  // if it already expired (e.g. an older Test 15s timestamp), fall back to another future timer or a live preview countdown instead of freezing on 00:00:00:00!
  if (Number.isFinite(primaryMs) && primaryMs > now) return primaryMs;
  const fallbacks = [
    SITE_CONFIG.debutTimestamp,
    SITE_CONFIG.duo?.debutTimestamp,
    activeTalent?.debutTimestamp
  ];
  for (const ts of fallbacks) {
    if (!ts) continue;
    const ms = Date.parse(ts);
    if (Number.isFinite(ms) && ms > now) return ms;
  }
  return PREVIEW_FALLBACK_DEBUT_MS;
}

function getCountdownParts(): { d: string; h: string; m: string; s: string } {
  const targetMs = getEffectiveCountdownTargetMs();
  const diff = Number.isFinite(targetMs) ? Math.max(0, targetMs - Date.now()) : 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    d: pad(Math.floor(diff / 86400000)),
    h: pad(Math.floor((diff % 86400000) / 3600000)),
    m: pad(Math.floor((diff % 3600000) / 60000)),
    s: pad(Math.floor((diff % 60000) / 1000))
  };
}

function getCountdownString(): string {
  const p = getCountdownParts();
  return `${p.d}D  ${p.h}H  ${p.m}M  ${p.s}S`;
}

const bgTimerLayer = createCrispTex(2048, 768, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  const p = getCountdownParts();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 280px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f4efe6';
  ctx.fillText(`${p.d} : ${p.h} : ${p.m} : ${p.s}`, w * 0.5, h * 0.52);
}, true);

const wallScene = new THREE.Scene();
const wallMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: QUAD_VERT,
  fragmentShader: WALL_FRAG,
  depthTest: false,
  depthWrite: false,
  uniforms: {
    uBgTimerTex: { value: bgTimerLayer.tex },
    uResolution: { value: new THREE.Vector2(window.innerWidth * bgDpr, window.innerHeight * bgDpr) },
    uCharCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uUiAnchor: { value: new THREE.Vector2(0.30, 0.55) },
    uPointer: { value: new THREE.Vector2(0, 0) },
    uAccentA: { value: new THREE.Color('#f2f0ec') },
    uAccentB: { value: new THREE.Color('#9aa0b4') },
    uTime: { value: 0 },
    uStage: { value: 0 },
    uStageVel: { value: 0 },
    uAirPressure: { value: 0 },
    uTransPulse: { value: 1.0 },
    uPortalWarp: { value: 0 },
    uPortalHit: { value: 0 },
    uPortalPivot: { value: new THREE.Vector2(0, 0) },
    uIsDuo: { value: 0 },
    uIsAgency: { value: 0 },
    uAudioLevel: { value: 0 },
    uSiteReady: { value: 0 },
    uBgTimerAlpha: { value: 0 },
    uBgTimerBlur: { value: 0 },
    uQuality: { value: adaptiveQuality }
  }
});
wallScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), wallMat));

// Infinite-Resolution Full-Screen Calligraphic Silk-Drapery Scene for DUO Background
const duoSplineScene = new THREE.Scene();
const duoSplineMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: QUAD_VERT,
  fragmentShader: DUO_SPLINE_FRAG,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uResolution: { value: new THREE.Vector2(window.innerWidth * bgDpr, window.innerHeight * bgDpr) },
    uTime: { value: 0 },
    uAudioLevel: { value: 0 },
    uStage: { value: 0 },
    uVis: { value: 0 },
    uActivePartner: { value: 0 },
    uColA: { value: new THREE.Color('#d6b26b') },
    uColB: { value: new THREE.Color('#8e84b8') }
  }
});
duoSplineScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), duoSplineMat));
let smoothDuoPartnerMix = 0.0;

// 3D Displaced Black-Obsidian Liquid-Lacquer Canvas for Agency Mode (Wide, smooth, zero cusp!)
const agencyArchScene = new THREE.Scene();
const agencyArchCam = new THREE.PerspectiveCamera(40, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 55);
agencyArchCam.position.set(0, 2.25, 5.8);
agencyArchCam.lookAt(0, 0.05, -4.5);

const agencyArchMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: AGENCY_STAGE_VERT,
  fragmentShader: AGENCY_STAGE_FRAG,
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uStage: { value: 0 },
    uAudioLevel: { value: 0 },
    uFocusXZ: { value: new THREE.Vector2(0.0, -4.2) },
    uVis: { value: 0 },
    uColA: { value: new THREE.Color('#d6b26b') },
    uColB: { value: new THREE.Color('#8e84b8') }
  }
});
const agencyArchGeo = new THREE.PlaneGeometry(38, 28, 64, 48);
agencyArchGeo.rotateX(-Math.PI * 0.30);
const agencyArchMesh = new THREE.Mesh(agencyArchGeo, agencyArchMat);
agencyArchMesh.position.set(0, -0.55, -5.2);
agencyArchMesh.frustumCulled = false;
agencyArchScene.add(agencyArchMesh);

// Optional Ethereal Agency Art-Echoes Scene (Desktop Agency 1st Section ONLY — deeply blended, calm, zero mouse motion!)
interface AgencyEchoSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  tex: THREE.Texture | null;
  loadedUrl: string;
  worldXFrac: number;
  worldYOff: number;
  worldZ: number;
  baseH: number;
  fallbackAspect: number;
  imgAspect: number;
  isFallbackArt: boolean;
  driftPhase: number;
  fadePhase: number;
  fadeSpeed: number;
  rotBase: number;
}
const agencyEchoScene = new THREE.Scene();
const agencyEchoTexLoader = new THREE.TextureLoader();
const agencyEchoSlots: AgencyEchoSlot[] = [];
let catalogAgencyArtUrls: string[] = [];
let agencyEchoesEnabled = SITE_CONFIG.agency.ambientArtEchoes !== false;
let smoothAgencyEchoVis = 0;

function detectImageTransparency(img: HTMLImageElement): boolean {
  try {
    const c = document.createElement('canvas');
    c.width = 24;
    c.height = 24;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let transparentPx = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 235) transparentPx++;
    }
    return transparentPx >= 18;
  } catch {
    return false;
  }
}

function initAgencyEchoSlots(): void {
  if (isPortrait || agencyEchoSlots.length > 0) return;
  const GOLDEN = 0.61803398875;
  const sessionOffset = Math.random();
  // 6 smaller, widely separated outer-perimeter slots strictly inside Agency Section 1 (Stage 0: OVERVIEW)
  const layoutSeeds: Array<{ xFrac: number; yFrac: number; z: number; h: number; aspect: number; rot: number }> = [
    { xFrac: -0.64, yFrac: 0.58, z: -1.62, h: 1.30, aspect: 0.78, rot: -0.036 },  // Upper-left
    { xFrac: 0.66, yFrac: 0.56, z: -1.76, h: 1.18, aspect: 1.30, rot: 0.032 },    // Upper-right
    { xFrac: -0.84, yFrac: -0.02, z: -1.86, h: 1.14, aspect: 1.26, rot: 0.024 },  // Mid-outer-left
    { xFrac: 0.83, yFrac: -0.04, z: -1.82, h: 1.22, aspect: 0.76, rot: -0.026 },  // Mid-outer-right
    { xFrac: -0.58, yFrac: -0.60, z: -1.68, h: 1.18, aspect: 1.28, rot: 0.030 },  // Lower-left
    { xFrac: 0.61, yFrac: -0.59, z: -1.58, h: 1.28, aspect: 0.78, rot: -0.034 }   // Lower-right
  ];

  for (let i = 0; i < layoutSeeds.length; i++) {
    const ls = layoutSeeds[i];
    const h1 = (sessionOffset + (i + 1) * GOLDEN) % 1;
    const h2 = (sessionOffset * 1.41 + (i + 1) * 0.7548776662) % 1;
    const mat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: AGENCY_ECHO_VERT,
      fragmentShader: AGENCY_ECHO_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uTex: { value: null },
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uSeed: { value: h1 * 14.0 + i * 2.9 },
        uHasAlpha: { value: 0.0 },
        uCoverScale: { value: new THREE.Vector2(1, 1) },
        uCoverOffset: { value: new THREE.Vector2(0, 0) },
        uAccentA: { value: new THREE.Color('#c8c4d4') },
        uAccentB: { value: new THREE.Color('#c43a3e') }
      }
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.visible = false;
    agencyEchoScene.add(mesh);
    agencyEchoSlots.push({
      mesh,
      mat,
      tex: null,
      loadedUrl: '',
      worldXFrac: ls.xFrac + (h1 - 0.5) * 0.055,
      worldYOff: ls.yFrac + (h2 - 0.5) * 0.08,
      worldZ: ls.z + (h1 - 0.5) * 0.20,
      baseH: ls.h * (0.93 + 0.14 * h2),
      fallbackAspect: ls.aspect,
      imgAspect: ls.aspect,
      isFallbackArt: false,
      driftPhase: i * 1.08 + h1 * Math.PI * 2,
      fadePhase: i * 1.15 + h2 * 1.4,
      fadeSpeed: 0.14 + 0.05 * h1,
      rotBase: ls.rot * (0.78 + 0.44 * h2)
    });
  }
}

function syncAgencyEchoTextures(): void {
  if (isPortrait || activeMode !== 'agency') return;
  initAgencyEchoSlots();
  const configured = Array.isArray(SITE_CONFIG.agency.ambientArtImages)
    ? SITE_CONFIG.agency.ambientArtImages.filter((u) => typeof u === 'string' && u.trim().length > 0).map(encodeAssetPath)
    : [];
  const customSources = configured.length > 0 ? configured : catalogAgencyArtUrls;
  const usingFallback = customSources.length === 0;
  const sources = (
    usingFallback
      ? resolvedTalents.map((t) => encodeAssetPath(t.iconUrl)).filter((u) => u.length > 0)
      : customSources
  ).slice(0, 6);
  if (sources.length === 0) return;

  for (let i = 0; i < agencyEchoSlots.length; i++) {
    const slot = agencyEchoSlots[i];
    const url = sources[i % sources.length];
    if (!url || (slot.loadedUrl === url && slot.isFallbackArt === usingFallback)) continue;
    slot.loadedUrl = url;
    slot.isFallbackArt = usingFallback;
    agencyEchoTexLoader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = true;
        if (slot.tex) slot.tex.dispose();
        slot.tex = tex;
        slot.mat.uniforms.uTex.value = tex;

        const img = tex.image as HTMLImageElement | undefined;
        const iw = img?.naturalWidth || img?.width || 1;
        const ih = img?.naturalHeight || img?.height || 1;
        const natAspect = THREE.MathUtils.clamp(iw / Math.max(1, ih), 0.45, 2.2);
        const hasAlpha = img ? detectImageTransparency(img) : false;

        if (!usingFallback) {
          // Real custom art (vertical, horizontal, transparent PNG, or full-bleed photo): use exact natural aspect ratio!
          slot.imgAspect = natAspect;
          slot.mat.uniforms.uHasAlpha.value = hasAlpha ? 1.0 : 0.0;
          (slot.mat.uniforms.uCoverScale.value as THREE.Vector2).set(1, 1);
          (slot.mat.uniforms.uCoverOffset.value as THREE.Vector2).set(0, 0);
        } else {
          // Demo fallback when no custom images are dropped in public/agency-art/ yet:
          // Frame artistically into varied vertical/horizontal cinema crops so they never read as square icon badges!
          slot.imgAspect = slot.fallbackAspect;
          slot.mat.uniforms.uHasAlpha.value = 0.0;
          const planeAspect = slot.fallbackAspect;
          if (planeAspect > natAspect) {
            (slot.mat.uniforms.uCoverScale.value as THREE.Vector2).set(0.88, (natAspect / planeAspect) * 0.88);
          } else {
            (slot.mat.uniforms.uCoverScale.value as THREE.Vector2).set((planeAspect / natAspect) * 0.88, 0.88);
          }
          (slot.mat.uniforms.uCoverOffset.value as THREE.Vector2).set(0, -0.04);
        }
      },
      undefined,
      () => undefined
    );
  }
}

// Persistent Background Velvet Smoke Scene (Rendered on #webgl-canvas BEHIND Live2D & UI — zero foreground obstruction!)
const bgSmokeScene = new THREE.Scene();
const bgSmokeCam = new THREE.PerspectiveCamera(42, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 30);
bgSmokeCam.position.set(0, 0, 3.2);

const bgSmokeMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: BG_SMOKE_VERT,
  fragmentShader: SMOKE_3D_FRAG,
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uStage: { value: 0 },
    uVis: { value: 0 },
    uIsAgency: { value: 0 },
    uAccentA: { value: new THREE.Color('#d6b26b') },
    uAccentB: { value: new THREE.Color('#8e84b8') }
  }
});
const bgSmokeInstanced = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), bgSmokeMat, isLowPowerDevice ? 2 : 3);
bgSmokeInstanced.frustumCulled = false;
bgSmokeScene.add(bgSmokeInstanced);

const ARCH_FOCUS_X = [0.0, 2.65, 2.35, -1.65];
const ARCH_FOCUS_Z = [-4.4, -3.1, -3.3, -4.0];
let smoothArchFX = 0.0;
let smoothArchFZ = -4.4;

const BASE_FOV = 34;
const uiCam = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 30);
uiCam.position.set(0, 0, 4.4);

const pbrScene = new THREE.Scene();
pbrScene.add(new THREE.AmbientLight('#201e26', 0.95));
const pbrKeyLight = new THREE.DirectionalLight('#fff6e5', 2.5);
pbrKeyLight.position.set(2.2, 2.8, 3.6);
pbrScene.add(pbrKeyLight);

const pbrPointA = new THREE.PointLight('#c8c4d4', 4.2, 8.0);
pbrScene.add(pbrPointA);

const pbrPointB = new THREE.PointLight('#c43a3e', 3.2, 8.0);
pbrScene.add(pbrPointB);

const pbrTextures = createThemePBRTextures(SITE_CONFIG.materialTheme);
allTexturesToPrewarm.push(pbrTextures.map, pbrTextures.roughnessMap, pbrTextures.normalMap);

const pbrSlabMaterial = new THREE.MeshPhysicalMaterial({
  map: pbrTextures.map,
  roughnessMap: pbrTextures.roughnessMap,
  normalMap: pbrTextures.normalMap,
  normalScale: new THREE.Vector2(0.75, 0.75),
  metalness: 0.52,
  roughness: 0.48,
  clearcoat: 0.78,
  clearcoatRoughness: 0.20,
  transparent: true,
  opacity: 0
});

const videoFaceLayer = createCrispTex(1024, 576, (ctx, w, h) => {
  const bgGrad = ctx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0, '#101018');
  bgGrad.addColorStop(0.55, '#09090e');
  bgGrad.addColorStop(1, '#0d0d15');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  const glow = ctx.createRadialGradient(w * 0.5, h * 0.40, 18, w * 0.5, h * 0.44, w * 0.52);
  glow.addColorStop(0, 'rgba(200, 196, 212, 0.16)');
  glow.addColorStop(0.50, 'rgba(123, 130, 158, 0.08)');
  glow.addColorStop(1, 'rgba(7, 7, 10, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.39;

  // Clean frosted play medallion (larger, balanced, zero stripes or clutter)
  ctx.fillStyle = 'rgba(242, 240, 236, 0.06)';
  ctx.beginPath();
  ctx.arc(cx, cy, 62, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(242, 240, 236, 0.72)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(cx, cy, 62, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#f2f0ec';
  ctx.beginPath();
  ctx.moveTo(cx - 14, cy - 22);
  ctx.lineTo(cx + 24, cy);
  ctx.lineTo(cx - 14, cy + 22);
  ctx.closePath();
  ctx.fill();

  const mediaCfg = getActiveMediaConfig();
  const resolvedVideoTitle =
    activePhase === 'predebut'
      ? mediaCfg.videoTitle
      : (mediaCfg.liveVideoTitle ?? mediaCfg.videoTitle);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  setTracking(ctx, '4px');
  ctx.font = '800 90px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f2f0ec';
  ctx.fillText(resolvedVideoTitle, cx, h * 0.75);
  setTracking(ctx, '0px');
});
videoFaceLayer.tex.colorSpace = THREE.SRGBColorSpace;

const videoShaderMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: /* glsl */ `
    out vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: VIDEO_SLATE_FRAG,
  transparent: true,
  uniforms: {
    uTex: { value: videoFaceLayer.tex },
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uHover: { value: 0 },
    uAccentA: { value: new THREE.Color('#c8c4d4') },
    uAccentB: { value: new THREE.Color('#7b829e') }
  }
});

const videoBoxGeo = new THREE.BoxGeometry(0.94, 0.53, 0.055);
const pbrVideoBox = new THREE.Mesh(videoBoxGeo, [
  pbrSlabMaterial, pbrSlabMaterial, pbrSlabMaterial, pbrSlabMaterial,
  videoShaderMat, pbrSlabMaterial
]);
pbrScene.add(pbrVideoBox);

const fxScene = new THREE.Scene();
const fxCam = new THREE.PerspectiveCamera(42, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 20);
fxCam.position.set(0, 0, 3.2);

const smokeMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: SMOKE_3D_VERT,
  fragmentShader: SMOKE_3D_FRAG,
  transparent: true,
  depthWrite: false,
  uniforms: {
    uTime: { value: 0 },
    uOpeningVeil: { value: 1.0 },
    uStage: { value: 0 },
    uAirPressure: { value: 0 },
    uPortalWarp: { value: 0 },
    uIsAgency: { value: 0 },
    uAccentA: { value: new THREE.Color('#d6b26b') },
    uAccentB: { value: new THREE.Color('#c8373b') }
  }
});
const smokeInstanced = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), smokeMat, 8);
smokeInstanced.frustumCulled = false;
fxScene.add(smokeInstanced);

// Close-range foreground anime vortex ribbons & impact slash layered cleanly in fxScene
const agencyFxMat = new THREE.ShaderMaterial({
  glslVersion: THREE.GLSL3,
  vertexShader: QUAD_VERT,
  fragmentShader: AGENCY_FX_FRAG,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uResolution: { value: new THREE.Vector2(window.innerWidth * dpr, window.innerHeight * dpr) },
    uTitleUv: { value: new THREE.Vector2(0.5, 0.5) },
    uTime: { value: 0 },
    uWarp: { value: 0 },
    uImpact: { value: 0 },
    uAccentA: { value: new THREE.Color('#d6b26b') },
    uAccentB: { value: new THREE.Color('#c8373b') }
  }
});
const agencyFxMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), agencyFxMat);
agencyFxMesh.frustumCulled = false;
agencyFxMesh.visible = false;
fxScene.add(agencyFxMesh);

// ============================================================================
// 4. ALL-WEBGL SHADER UI (SOLO, DUO & 2-LAYER AGENCY HUB + DRILL-DOWN)
// ============================================================================
const uiScene = new THREE.Scene();
const talentUiGroup = new THREE.Group();
const hubUiGroup = new THREE.Group();
// Stay hidden until runtime /site-data.json resolves so Solo never ghosts before Duo or Agency loads
talentUiGroup.visible = false;
hubUiGroup.visible = false;
uiScene.add(talentUiGroup);
uiScene.add(hubUiGroup);

interface HitZone {
  id: string;
  stageIdx: number;
  action:
    | 'nav'
    | 'backToRoster'
    | 'profileTab'
    | 'duoProfile'
    | 'duoSwitch'
    | 'exp'
    | 'voiceCue'
    | 'link'
    | 'roster'
    | 'agencyPage'
    | 'agencyTab'
    | 'enterTalentShowcase'
    | 'openVideo'
    | 'broadcastFilter';
  navTarget?: number;
  url?: string;
  audioUrl?: string;
  uvBox: [number, number, number, number];
}

interface ResolvedExpression {
  id: string;
  label: string;
  fileUrl: string;
  category?: ExpressionCategory;
}

interface ParsedExpParam {
  idx: number;
  value: number;
  blend: string;
}

interface ExpRegion {
  lx0: number;
  ly0: number;
  lx1: number;
  ly1: number;
  cxLocal: number;
  cyLocal: number;
  spanLocal: number;
  area: number;
}

interface ModelSlot {
  talentId: string;
  modelUrl: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model: any | null;
  pakCleanup: (() => void) | null;
  initParamOverrides: Record<string, number>;
  applyOverridesNow: (() => void) | null;
  ensureExpRegion: ((expId: string) => ExpRegion | undefined) | null;
  baseScale: number;
  origWidth: number;
  origHeight: number;
  headTopFrac: number;
  feetBotFrac: number;
  bodySpanFrac: number;
  bodyCenterXFrac: number;
  widthAspect: number;
  heightCm: number;
  autoAccentA: string;
  autoAccentB: string;
  resolvedExpressions: ResolvedExpression[];
  expressionDefs: Map<string, ParsedExpParam[]>;
  expressionWeights: Map<string, number>;
  expRegionMap: Map<string, ExpRegion>;
  activeExpSet: Set<string>;
  lastToggledExpId: string;
}

function createModelSlot(): ModelSlot {
  return {
    talentId: '',
    modelUrl: '',
    model: null,
    pakCleanup: null,
    initParamOverrides: {},
    applyOverridesNow: null,
    ensureExpRegion: null,
    baseScale: 0.25,
    origWidth: 2000,
    origHeight: 2800,
    headTopFrac: 0.08,
    feetBotFrac: 0.96,
    bodySpanFrac: 0.88,
    bodyCenterXFrac: 0.50,
    widthAspect: 0.72,
    heightCm: 160,
    autoAccentA: '#f2f0ec',
    autoAccentB: '#9aa0b4',
    resolvedExpressions: [],
    expressionDefs: new Map(),
    expressionWeights: new Map(),
    expRegionMap: new Map(),
    activeExpSet: new Set(),
    lastToggledExpId: ''
  };
}

const primarySlot = createModelSlot();
const secondarySlot = createModelSlot();

function getActiveFormSlot(): ModelSlot {
  if (activeMode === 'duo' && duoActiveIdx === 1 && secondarySlot.model) {
    return secondarySlot;
  }
  return primarySlot;
}

live2dCanvas.style.opacity = '0';

const hitZones: HitZone[] = [];
let profileSubTab: 'identity' | 'notes' = 'identity';
let pendingProfileTab: 'identity' | 'notes' | null = null;
let profileTabPhase: 'idle' | 'out' | 'in' = 'idle';
let profileTabTimer = 0;

const MAX_ACTIVE_EXPRESSIONS = 5;
const EXP_CLICK_COOLDOWN_MS = 260;
let lastExpClickMs = 0;

const expButtonUvMap = new Map<string, [number, number]>();
let closeupVis = 0;
let closeupSummon = 0;
let closeupMorphVeil = 0;
let closeupCancelWave = 0;
let smoothFocusLX = 0;
let smoothFocusLY = -220;
let smoothFocusSpan = 320;
let previewFocusInitialized = false;

interface SpellBolt {
  slot: ModelSlot;
  expId: string;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  arcH: number;
  progress: number;
}
const activeSpellBolts: SpellBolt[] = [];

const OUTFIT_TOKENS = new Set([
  'hat', 'clothe', 'clothes', 'robe', 'coat', 'jacket', 'dress', 'outfit',
  'talisman', 'seal', 'horn', 'horns', 'wing', 'wings', 'tail', 'ear', 'ears',
  'glasses', 'shades', 'acc', 'mantle', 'ribbon', 'familiar', 'charm', 'headpiece',
  'hairpin', 'crown', 'gloves', 'scarf', 'witch'
]);
const EYES_TOKENS = new Set([
  'black', 'dark', 'red', 'crimson', 'blue', 'gold', 'purple', 'white', 'symbol',
  'eye', 'eyes', 'iris', 'pupil', 'glow', 'shadow', 'star', 'hollow', 'eclipse',
  'dizzy', 'closed', 'squint', 'shine', 'wink'
]);

function categorizeExpressions(exps: ResolvedExpression[]) {
  const outfit: ResolvedExpression[] = [];
  const eyes: ResolvedExpression[] = [];
  const face: ResolvedExpression[] = [];

  for (const exp of exps) {
    if (exp.category === 'hidden') continue;
    if (exp.category === 'outfit') {
      outfit.push(exp);
      continue;
    }
    if (exp.category === 'eyes') {
      eyes.push(exp);
      continue;
    }
    if (exp.category === 'face') {
      face.push(exp);
      continue;
    }
    const tokens = `${exp.id} ${exp.label}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (tokens.some((t) => OUTFIT_TOKENS.has(t))) {
      outfit.push(exp);
    } else if (tokens.some((t) => EYES_TOKENS.has(t))) {
      eyes.push(exp);
    } else {
      face.push(exp);
    }
  }

  const groups: Array<{ title: string; items: ResolvedExpression[] }> = [];
  if (face.length > 0) groups.push({ title: 'FACE', items: face });
  if (eyes.length > 0) groups.push({ title: 'EYES', items: eyes });
  if (outfit.length > 0) groups.push({ title: 'OUTFIT', items: outfit });
  return groups;
}

let activeCueId = '';
let loadedSchedule: ScheduleItem[] = [...activeTalent.schedule];
let targetStage = 0;

function makeVec4Slots(n: number): THREE.Vector4[] {
  return Array.from({ length: n }, () => new THREE.Vector4(-1, -1, -1, -1));
}

const profileFeaturedBoxes = makeVec4Slots(4);
const profileSealedBoxes = makeVec4Slots(8);
const formActiveBoxes = makeVec4Slots(12);
const mediaActiveBoxes = makeVec4Slots(12);
const hubFeaturedBoxes = makeVec4Slots(4);

function clearStageHits(stageIdx: number): void {
  for (let i = hitZones.length - 1; i >= 0; i--) {
    if (hitZones[i].stageIdx === stageIdx) hitZones.splice(i, 1);
  }
}

function addHit(
  stageIdx: number,
  id: string,
  action: HitZone['action'],
  w: number,
  h: number,
  x: number,
  y: number,
  bw: number,
  bh: number,
  extra?: { navTarget?: number; url?: string; audioUrl?: string }
) {
  hitZones.push({
    id,
    stageIdx,
    action,
    navTarget: extra?.navTarget,
    url: extra?.url,
    audioUrl: extra?.audioUrl,
    uvBox: [x / w, 1.0 - (y + bh) / h, (x + bw) / w, 1.0 - y / h]
  });
}

function toUvRect(w: number, h: number, x: number, y: number, bw: number, bh: number): THREE.Vector4 {
  return new THREE.Vector4(x / w, 1.0 - (y + bh) / h, (x + bw) / w, 1.0 - y / h);
}

function setTracking(ctx: CanvasRenderingContext2D, value: string): void {
  const c = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if ('letterSpacing' in c) c.letterSpacing = value;
}

function drawWrappedLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number
): number {
  const words = text.split(/\s+/);
  let line = '';
  let curY = y;
  for (let i = 0; i < words.length; i++) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      ctx.fillText(line, x, curY);
      line = words[i];
      curY += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

function makeHeroNameMaterial(tex: THREE.Texture, leadAccent: number, stagger: number) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TYPO_VERT,
    fragmentShader: HERO_NAME_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTex: { value: tex },
      uTime: { value: 0 },
      uVis: { value: 0 },
      uSide: { value: -1 },
      uMorphPeak: { value: 0 },
      uReveal: { value: 1.0 },
      uAirSpeed: { value: 0 },
      uAirPressure: { value: 0 },
      uAudioLevel: { value: 0 },
      uCharCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uAccentA: { value: new THREE.Color(activeTalent.accentA) },
      uAccentB: { value: new THREE.Color(activeTalent.accentB) },
      uLeadColA: { value: new THREE.Color(activeTalent.accentA) },
      uLeadColB: { value: new THREE.Color(activeTalent.accentB) },
      uAccentLead: { value: leadAccent },
      uStagger: { value: stagger }
    }
  });
}

function makeSilkTitleMaterial(tex: THREE.Texture, introMode: number) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TYPO_VERT,
    fragmentShader: TITLE_SILK_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTex: { value: tex },
      uTime: { value: 0 },
      uVis: { value: 0 },
      uIntroMode: { value: introMode },
      uAirSpeed: { value: 0 },
      uAudioLevel: { value: 0 },
      uAccentA: { value: new THREE.Color(activeTalent.accentA) },
      uAccentB: { value: new THREE.Color(activeTalent.accentB) }
    }
  });
}

function makeGlyphMaterial(tex: THREE.Texture, side: -1 | 1) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TYPO_VERT,
    fragmentShader: TYPO_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTex: { value: tex },
      uTime: { value: 0 },
      uVis: { value: 0 },
      uSide: { value: side },
      uAirSpeed: { value: 0 },
      uAirPressure: { value: 0 },
      uAudioLevel: { value: 0 },
      uFeaturedBoxes: { value: makeVec4Slots(4) },
      uSealedBoxes: { value: makeVec4Slots(8) },
      uActiveBoxes: { value: makeVec4Slots(12) },
      uCharCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uAccentA: { value: new THREE.Color(activeTalent.accentA) },
      uAccentB: { value: new THREE.Color(activeTalent.accentB) },
      uHoverBox: { value: new THREE.Vector4(-1, -1, -1, -1) },
      uTabFade: { value: 1.0 },
      uTabShiftY: { value: 0.0 },
      uTabHeaderCut: { value: 0.925 },
      uSoftFade: { value: 0.0 }
    }
  });
}

// Fixed Compact Top-Right Navigation HUD (Desktop) / Liquid-Obsidian Bottom Pill Dock (Portrait)
const topRightNav = document.createElement('nav');
topRightNav.id = 'top-right-nav';
const navRimClip = document.createElement('span');
navRimClip.className = 'nav-rim-clip';
navRimClip.setAttribute('aria-hidden', 'true');
const navGlassFill = document.createElement('span');
navGlassFill.className = 'nav-glass-fill';
navGlassFill.setAttribute('aria-hidden', 'true');
const navPillGlider = document.createElement('span');
navPillGlider.className = 'nav-pill-glider';
navPillGlider.setAttribute('aria-hidden', 'true');
topRightNav.appendChild(navRimClip);
topRightNav.appendChild(navGlassFill);
topRightNav.appendChild(navPillGlider);
document.body.appendChild(topRightNav);

let lastNavSignature = '';

function syncNavPillGlider(): void {
  const activeBtn = topRightNav.querySelector('button.is-active') as HTMLButtonElement | null;
  if (!activeBtn || !isPortraitViewport()) {
    navPillGlider.style.opacity = '0';
    return;
  }
  const left = activeBtn.offsetLeft;
  const width = activeBtn.offsetWidth;
  if (width > 0) {
    navPillGlider.style.width = `${width}px`;
    navPillGlider.style.transform = `translate3d(${left}px, 0, 0)`;
    navPillGlider.style.opacity = '1';
  }
}

const navLayer = {
  redraw: () => {
    interface NavItem {
      label: string;
      active: boolean;
      action: 'nav' | 'backToRoster';
      target?: number;
    }
    const items: NavItem[] = isHubView()
      ? [
          { label: 'OVERVIEW', active: targetStage === 0, action: 'nav', target: 0 },
          { label: 'TALENTS', active: targetStage === 1, action: 'nav', target: 1 },
          { label: 'BROADCAST', active: targetStage === 2, action: 'nav', target: 2 },
          { label: 'OFFICIAL', active: targetStage === 3, action: 'nav', target: 3 }
        ]
      : activeMode === 'agency'
      ? [
          { label: 'ROSTER', active: false, action: 'backToRoster' },
          { label: 'PROFILE', active: targetStage === 0, action: 'nav', target: 0 },
          { label: activePhase === 'predebut' ? 'TEASER' : 'FORM', active: targetStage === 1, action: 'nav', target: 1 },
          { label: 'MEDIA', active: targetStage === 2, action: 'nav', target: 2 },
          { label: 'LINKS', active: targetStage === 3, action: 'nav', target: 3 }
        ]
      : [
          { label: 'PROFILE', active: targetStage === 0, action: 'nav', target: 0 },
          { label: activePhase === 'predebut' ? 'TEASER' : 'FORM', active: targetStage === 1, action: 'nav', target: 1 },
          { label: 'MEDIA', active: targetStage === 2, action: 'nav', target: 2 },
          { label: 'LINKS', active: targetStage === 3, action: 'nav', target: 3 }
        ];

    topRightNav.classList.toggle('is-compact-5', items.length >= 5);
    const sig = items.map((x) => `${x.label}:${x.action}:${x.target ?? ''}`).join('|');

    if (sig !== lastNavSignature) {
      lastNavSignature = sig;
      topRightNav.querySelectorAll('button').forEach((b) => b.remove());
      for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = item.label;
        if (item.active) btn.classList.add('is-active');
        if (item.action === 'backToRoster') btn.classList.add('is-back');
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (item.action === 'backToRoster') {
            void returnToAgencyRoster();
          } else if (item.target !== undefined) {
            goToStage(item.target);
          }
        });
        topRightNav.appendChild(btn);
      }
    } else {
      const btns = topRightNav.querySelectorAll('button');
      items.forEach((item, idx) => {
        const btn = btns[idx];
        if (!btn) return;
        btn.classList.toggle('is-active', item.active);
        btn.classList.toggle('is-back', item.action === 'backToRoster');
      });
    }
    requestAnimationFrame(syncNavPillGlider);
  }
};

// Dynamic Hero Name Meshes (Inside talentUiGroup)
interface NameWordSpec {
  ch: string;
  row: 0 | 1;
  idx: number;
  lead: number;
  widthRatio: number;
}

interface MorphGlyph {
  row: 0 | 1;
  colIdx: number;
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  redraw: () => void;
  introPos: THREE.Vector3;
  introScale: number;
  s0Pos: THREE.Vector3;
  s0Scale: number;
}

let nameWords: NameWordSpec[] = [];
let morphGlyphs: MorphGlyph[] = [];
let duoMemberWords: NameWordSpec[] = [];
let duoMemberGlyphs: MorphGlyph[] = [];
let jpWords: NameWordSpec[] = [];
let jpGlyphs: MorphGlyph[] = [];

function buildGlyphSet(
  firstName: string,
  lastName: string,
  isJp = false
): { words: NameWordSpec[]; glyphs: MorphGlyph[] } {
  const words: NameWordSpec[] = [
    ...Array.from(firstName.trim()).map((ch, idx) => ({
      ch, row: 0 as const, idx, lead: idx === 0 ? 1 : 0, widthRatio: isJp ? 0.76 : ch === 'I' ? 0.34 : 0.62
    })),
    ...Array.from(lastName.trim()).map((ch, idx) => ({
      ch, row: 1 as const, idx, lead: 0, widthRatio: isJp ? 0.76 : ch === 'I' ? 0.34 : 0.62
    }))
  ];

  const glyphs = words.map((spec, globalIdx) => {
    const layer = createCrispTex(512, 640, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#f4efe6';
      if (isJp) {
        ctx.font = '800 360px "M PLUS 1", "Zen Kaku Gothic New", sans-serif';
        if (spec.ch === 'ー' || spec.ch === '－' || spec.ch === '-') {
          ctx.save();
          ctx.translate(w * 0.5, h * 0.52);
          ctx.rotate(Math.PI * 0.5);
          ctx.fillText(spec.ch, 0, 0);
          ctx.restore();
        } else {
          ctx.fillText(spec.ch, w * 0.5, h * 0.52);
        }
      } else {
        ctx.font = '800 500px "Barlow Condensed", sans-serif';
        ctx.fillText(spec.ch, w * 0.5, h * 0.53);
      }
    }, false, false);
    layer.redraw();
    fxRenderer?.initTexture(layer.tex);
    const mat = makeHeroNameMaterial(layer.tex, spec.lead, globalIdx / Math.max(1, words.length - 1));
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(512 / 640, 1), mat);
    talentUiGroup.add(mesh);
    return {
      row: spec.row,
      colIdx: spec.idx,
      mesh,
      mat,
      redraw: layer.redraw,
      introPos: new THREE.Vector3(),
      introScale: 1,
      s0Pos: new THREE.Vector3(),
      s0Scale: 1
    };
  });

  return { words, glyphs };
}

function disposeGlyphList(list: MorphGlyph[]): void {
  for (const old of list) {
    talentUiGroup.remove(old.mesh);
    const tex = old.mat.uniforms?.uTex?.value as THREE.Texture | undefined;
    if (tex) {
      tex.dispose();
      const idx = allTexturesToPrewarm.indexOf(tex);
      if (idx >= 0) allTexturesToPrewarm.splice(idx, 1);
      const img = tex.image as HTMLCanvasElement | undefined;
      if (img && typeof img.width === 'number') {
        img.width = 0;
        img.height = 0;
      }
    }
    old.mesh.geometry.dispose();
    old.mat.dispose();
  }
}

function rebuildHeroNameMeshes(firstName: string, lastName: string): void {
  disposeGlyphList(morphGlyphs);
  const built = buildGlyphSet(firstName, lastName, false);
  nameWords = built.words;
  morphGlyphs = built.glyphs;

  disposeGlyphList(duoMemberGlyphs);
  if (activeMode === 'duo') {
    const curP = getActiveDuoPartner();
    const builtMember = buildGlyphSet(curP.firstName, curP.lastName, false);
    duoMemberWords = builtMember.words;
    duoMemberGlyphs = builtMember.glyphs;
  } else {
    duoMemberWords = [];
    duoMemberGlyphs = [];
  }

  disposeGlyphList(jpGlyphs);
  const heroNames = getHeroDisplayNames();
  const builtJp = buildGlyphSet(heroNames.nativeFirst, heroNames.nativeLast, true);
  jpWords = builtJp.words;
  jpGlyphs = builtJp.glyphs;
}

if (!isPortrait) {
  const heroNames = getHeroDisplayNames();
  rebuildHeroNameMeshes(heroNames.first, heroNames.last);
}

const introLabelLayer = createCrispTex(1200, 200, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  const centered = activeMode === 'duo';
  ctx.textAlign = centered ? 'center' : 'right';
  ctx.textBaseline = 'middle';

  const label =
    activeMode === 'agency'
      ? `${SITE_CONFIG.agency.name}   ${SITE_CONFIG.agency.unit}`
      : activeMode === 'duo'
      ? SITE_CONFIG.duo.unitTitle
      : SITE_CONFIG.talent.introLabel;

  ctx.font = '800 80px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText(label, centered ? w * 0.5 : w - 24, h * 0.52);
});
const introLabelMat = makeSilkTitleMaterial(introLabelLayer.tex, 1.0);
const introLabelMesh = new THREE.Mesh(new THREE.PlaneGeometry(1200 / 200, 1), introLabelMat);
talentUiGroup.add(introLabelMesh);

function drawFittedText(
  ctx: CanvasRenderingContext2D,
  rawText: string,
  x: number,
  y: number,
  maxWidth: number,
  baseSize: number,
  minSize: number,
  weight = 800,
  family = '"Barlow Condensed", sans-serif',
  maxLines = 2
): { width: number; height: number; fontSize: number } {
  const text = String(rawText ?? '').trim();
  if (!text) return { width: 0, height: baseSize, fontSize: baseSize };

  ctx.font = `${weight} ${baseSize}px ${family}`;
  const fullW = ctx.measureText(text).width;
  if (fullW <= maxWidth) {
    ctx.fillText(text, x, y);
    return { width: fullW, height: baseSize, fontSize: baseSize };
  }

  // First try smooth proportional down-scaling down to minSize so normal grid row heights stay visually identical
  const scaled = Math.floor(baseSize * (maxWidth / Math.max(1, fullW)));
  if (scaled >= minSize || maxLines <= 1) {
    const fs = Math.max(minSize, scaled);
    ctx.font = `${weight} ${fs}px ${family}`;
    let out = text;
    if (ctx.measureText(out).width > maxWidth) {
      while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
        out = out.slice(0, -1).trimEnd();
      }
      out = `${out}…`;
    }
    const yShift = ctx.textBaseline === 'top' ? Math.round((baseSize - fs) * 0.24) : 0;
    ctx.fillText(out, x, y + yShift);
    return { width: Math.min(maxWidth, ctx.measureText(out).width), height: fs, fontSize: fs };
  }

  // Still wider than maxWidth even at minSize -> wrap cleanly onto up to maxLines inside column bounds
  const fs = minSize;
  ctx.font = `${weight} ${fs}px ${family}`;
  const tokens = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const tok of tokens) {
    const cand = cur ? `${cur} ${tok}` : tok;
    if (ctx.measureText(cand).width <= maxWidth) {
      cur = cand;
    } else if (!cur) {
      // Single ultra-long token (e.g. long CJK string or hashtag): split cleanly by char
      let part = '';
      for (const ch of Array.from(tok)) {
        if (ctx.measureText(part + ch).width <= maxWidth || !part) part += ch;
        else {
          lines.push(part);
          part = ch;
        }
      }
      cur = part;
    } else {
      lines.push(cur);
      cur = tok;
    }
  }
  if (cur) lines.push(cur);

  const clamped = lines.slice(0, maxLines);
  if (lines.length > maxLines) {
    let last = clamped[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    clamped[maxLines - 1] = `${last}…`;
  }

  const lineH = Math.round(fs * 1.06);
  let maxDrawnW = 0;
  clamped.forEach((ln, idx) => {
    ctx.fillText(ln, x, y + idx * lineH);
    maxDrawnW = Math.max(maxDrawnW, ctx.measureText(ln).width);
  });
  return { width: Math.min(maxWidth, maxDrawnW), height: clamped.length * lineH, fontSize: fs };
}

const affilLayer = createCrispTex(1280, 180, (ctx, _w, h) => {
  ctx.clearRect(0, 0, 1280, 180);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  const label =
    activeMode === 'agency'
      ? activeTalent.unitTitle
      : activeMode === 'duo'
      ? SITE_CONFIG.duo.unitTitle
      : activePhase === 'predebut'
      ? SITE_CONFIG.talent.affiliation.predebutTitle
      : SITE_CONFIG.talent.affiliation.independentTitle;

  ctx.fillStyle = activeMode === 'agency' ? '#c43a3e' : '#c8c4d4';
  drawFittedText(ctx, label, 40, h * 0.54, 1200, 96, 54, 800, '"Barlow Condensed", sans-serif', 1);
});
const affilMat = makeSilkTitleMaterial(affilLayer.tex, 0.0);
const affilMesh = new THREE.Mesh(new THREE.PlaneGeometry(1280 / 180, 1), affilMat);
talentUiGroup.add(affilMesh);

const s0MetaLayer = createCrispTex(1280, 1260, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(0);
  for (let i = 0; i < 4; i++) profileFeaturedBoxes[i].set(-1, -1, -1, -1);
  for (let i = 0; i < 8; i++) profileSealedBoxes[i].set(-1, -1, -1, -1);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  let featIdx = 0;
  let sealIdx = 0;

  const activeTabView = pendingProfileTab ?? profileSubTab;
  const tabY = 16;
  ctx.font = '800 48px "Barlow Condensed", sans-serif';

  if (activeMode === 'duo') {
    const curP = getActiveDuoPartner();
    const duoTabs = [
      { id: 'duo_shared', label: 'DUO OVERVIEW', action: 'duoProfile' as const, active: activeTabView === 'identity' && duoProfileView === 'shared' },
      { id: 'duo_member', label: `${curP.firstName} ${curP.lastName}`, action: 'duoProfile' as const, active: activeTabView === 'identity' && duoProfileView === 'member' },
      { id: 'tab_notes', label: 'TAGS & NOTES', action: 'profileTab' as const, active: activeTabView === 'notes' }
    ];
    let tx = 40;
    for (const tb of duoTabs) {
      ctx.fillStyle = tb.active ? '#f2f0ec' : 'rgba(242, 240, 236, 0.40)';
      ctx.fillText(tb.label, tx, tabY);
      const tw = ctx.measureText(tb.label).width;
      addHit(0, tb.id, tb.action, w, h, tx - 16, tabY - 10, tw + 32, 62);
      tx += tw + 68;
    }
  } else {
    const tab1Label = 'IDENTITY';
    const tab2Label = 'TAGS & NOTES';
    const tab1W = ctx.measureText(tab1Label).width;
    const tab2W = ctx.measureText(tab2Label).width;
    const tab1X = 40;
    const tab2X = tab1X + tab1W + 76;

    ctx.fillStyle = activeTabView === 'identity' ? '#f2f0ec' : 'rgba(242, 240, 236, 0.40)';
    ctx.fillText(tab1Label, tab1X, tabY);
    addHit(0, 'tab_identity', 'profileTab', w, h, tab1X - 16, tabY - 10, tab1W + 32, 62);

    ctx.fillStyle = activeTabView === 'notes' ? '#f2f0ec' : 'rgba(242, 240, 236, 0.40)';
    ctx.fillText(tab2Label, tab2X, tabY);
    addHit(0, 'tab_notes', 'profileTab', w, h, tab2X - 16, tabY - 10, tab2W + 32, 62);
  }

  let cursorY = 122;

  let sourceBio = activeTalent.bio;
  let sourceSpecs = activeTalent.specs;
  let sourceTraits = activeTalent.traits;
  let sourceHashtags = activeTalent.hashtags;

  if (activeMode === 'duo') {
    const curP = getActiveDuoPartner();
    if (duoProfileView === 'shared') {
      sourceBio = SITE_CONFIG.duo.bio;
      sourceSpecs = SITE_CONFIG.duo.specs;
      sourceTraits = SITE_CONFIG.duo.traits;
      sourceHashtags = SITE_CONFIG.duo.hashtags;
    } else {
      sourceBio = curP.bio;
      sourceSpecs = curP.specs;
      sourceTraits = curP.traits;
      sourceHashtags = curP.hashtags;
    }
  }

  const allSpecs =
    activePhase === 'predebut'
      ? [
          ...sourceSpecs.filter((s) => (s.revealPhase ?? 'always') === 'always'),
          ...sourceSpecs.filter((s) => s.revealPhase === 'live')
        ]
      : sourceSpecs;

  const primarySpecs = allSpecs.slice(0, 10);
  const overflowSpecs = allSpecs.slice(10);

  if (profileSubTab === 'identity') {
    if (sourceBio.length > 0) {
      const fullLore = sourceBio.join(' ').trim();
      const veryLongLore = fullLore.length > 260 || sourceBio.length > 3;
      const denseLore = fullLore.length > 165 || sourceBio.length > 2;
      const bioFontPx = veryLongLore ? 33 : denseLore ? 37 : 41;
      const bioLineH = veryLongLore ? 43 : denseLore ? 49 : 55;
      setTracking(ctx, '0.3px');
      ctx.font = `600 ${bioFontPx}px "Barlow", "Zen Kaku Gothic New", sans-serif`;
      ctx.fillStyle = 'rgba(242, 240, 236, 0.92)';
      for (const line of sourceBio) {
        cursorY = drawWrappedLines(ctx, line, 40, cursorY, 1180, bioLineH);
      }
      setTracking(ctx, '0px');
      cursorY += veryLongLore ? 20 : denseLore ? 24 : 32;
    }

    const availSpecH = Math.max(440, h - cursorY - (isPortraitViewport() ? 110 : 40));
    const specRows = Math.max(1, Math.ceil(primarySpecs.length / 2));
    const maxRowGap = isPortraitViewport() ? 132 : activeMode === 'duo' ? 152 : 158;
    const rowGap = Math.min(maxRowGap, Math.floor(availSpecH / specRows));
    const colMaxW = 556;
    primarySpecs.forEach((sp, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 40 + col * 600;
      const y = cursorY + row * rowGap;
      const locked = activePhase === 'predebut' && sp.revealPhase === 'live';

      setTracking(ctx, '3px');
      ctx.fillStyle = 'rgba(244, 239, 230, 0.54)';
      drawFittedText(ctx, sp.label, x, y, colMaxW, 31, 22, 700, '"Barlow Condensed", sans-serif', 1);
      setTracking(ctx, '0px');

      const valText = locked ? 'SEALED UNTIL DEBUT' : sp.value;
      ctx.fillStyle = locked ? 'rgba(196, 58, 62, 0.86)' : sp.featured ? '#c8c4d4' : '#f2f0ec';
      const fitted = drawFittedText(
        ctx,
        valText,
        x,
        y + 36,
        colMaxW,
        locked ? 44 : 60,
        locked ? 30 : 36,
        800,
        '"Barlow Condensed", sans-serif',
        rowGap >= 134 ? 2 : 1
      );

      if (locked && sealIdx < 8) {
        profileSealedBoxes[sealIdx++].copy(toUvRect(w, h, x - 12, y + 32, fitted.width + 24, Math.max(66, fitted.height + 16)));
      } else if (!locked && sp.featured && featIdx < 4) {
        profileFeaturedBoxes[featIdx++].copy(toUvRect(w, h, x - 16, y + 30, fitted.width + 32, Math.max(76, fitted.height + 20)));
      }
    });
  } else {
    if (overflowSpecs.length > 0) {
      const colMaxW = 556;
      overflowSpecs.forEach((sp, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 40 + col * 600;
        const y = cursorY + row * 150;
        const locked = activePhase === 'predebut' && sp.revealPhase === 'live';

        setTracking(ctx, '3px');
        ctx.fillStyle = 'rgba(244, 239, 230, 0.54)';
        drawFittedText(ctx, sp.label, x, y, colMaxW, 31, 22, 700, '"Barlow Condensed", sans-serif', 1);
        setTracking(ctx, '0px');

        const valText = locked ? 'SEALED UNTIL DEBUT' : sp.value;
        ctx.fillStyle = locked ? 'rgba(200, 55, 59, 0.78)' : sp.featured ? '#d6b26b' : '#f4efe6';
        const fitted = drawFittedText(
          ctx,
          valText,
          x,
          y + 35,
          colMaxW,
          locked ? 44 : 58,
          locked ? 30 : 34,
          800,
          '"Barlow Condensed", sans-serif',
          2
        );

        if (locked && sealIdx < 8) {
          profileSealedBoxes[sealIdx++].copy(toUvRect(w, h, x - 12, y + 30, fitted.width + 24, Math.max(64, fitted.height + 16)));
        }
      });
      const rows = Math.ceil(overflowSpecs.length / 2);
      cursorY += rows * 144 + 62;
    }

    if (sourceTraits.length > 0) {
      for (const tr of sourceTraits) {
        const locked = activePhase === 'predebut' && tr.revealPhase === 'live';
        setTracking(ctx, '3px');
        ctx.font = '700 28px "Barlow Condensed", sans-serif';
        ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
        ctx.fillText(tr.label, 40, cursorY);
        setTracking(ctx, '0px');

        const valText = locked ? 'SEALED UNTIL DEBUT' : tr.value;
        ctx.font = locked ? '800 40px "Barlow Condensed", sans-serif' : '600 34px "Barlow", "Zen Kaku Gothic New", sans-serif';
        ctx.fillStyle = locked
          ? 'rgba(196, 58, 62, 0.84)'
          : tr.label.includes('GUIDELINE')
          ? '#c8c4d4'
          : 'rgba(242, 240, 236, 0.88)';
        const nextY = drawWrappedLines(ctx, valText, 40, cursorY + 34, 1180, 48);
        if (locked && sealIdx < 8) {
          profileSealedBoxes[sealIdx++].copy(toUvRect(w, h, 28, cursorY + 24, 460, 60));
        }
        cursorY = nextY + 26;
      }
      cursorY += 42;
    }

    if (sourceHashtags.length > 0) {
      sourceHashtags.forEach((ht, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const x = 40 + col * 600;
        const y = cursorY + row * 124;

        setTracking(ctx, '3px');
        ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
        drawFittedText(ctx, ht.label, x, y, 556, 28, 22, 700, '"Barlow Condensed", sans-serif', 1);
        setTracking(ctx, '0px');

        ctx.fillStyle = '#c8c4d4';
        drawFittedText(ctx, ht.tag, x, y + 32, 556, 50, 32, 800, '"Barlow Condensed", sans-serif', 1);
      });
    }
  }
});
const s0MetaMat = makeGlyphMaterial(s0MetaLayer.tex, -1);
const s0MetaMesh = new THREE.Mesh(new THREE.PlaneGeometry(1280 / 1260, 1), s0MetaMat);
talentUiGroup.add(s0MetaMesh);

const s1PanelLayer = createCrispTex(1280, 1280, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(1);
  for (let i = 0; i < 12; i++) formActiveBoxes[i].set(-1, -1, -1, -1);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const portrait = isPortraitViewport();

  if (activePhase === 'predebut') {
    setTracking(ctx, '4px');
    ctx.font = `700 ${portrait ? 34 : 38}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#c8c4d4';
    ctx.fillText('PRE-DEBUT TEASER', 60, portrait ? 32 : 95);
    setTracking(ctx, '0px');

    ctx.font = `800 ${portrait ? 132 : 195}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#f2f0ec';
    ctx.fillText('COUNTDOWN', 55, portrait ? 72 : 145);

    ctx.font = `800 ${portrait ? 86 : 98}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#c43a3e';
    ctx.fillText(getCountdownString(), 60, portrait ? 216 : 365);

    setTracking(ctx, '4px');
    ctx.font = `700 ${portrait ? 32 : 34}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = 'rgba(244, 239, 230, 0.74)';
    ctx.fillText(activeMode === 'duo' ? SITE_CONFIG.duo.predebutLine : activeTalent.predebutLine, 60, portrait ? 324 : 495);
    setTracking(ctx, '0px');
  } else {
    expButtonUvMap.clear();
    const formSlot = getActiveFormSlot();

    const formKicker =
      activeMode === 'duo'
        ? `${getActiveDuoPartner().firstName} ${getActiveDuoPartner().lastName}   EXPRESSIONS`
        : 'EXPRESSIONS';

    setTracking(ctx, '4px');
    ctx.font = `700 ${portrait ? 34 : 38}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(formKicker, 64, portrait ? 18 : 24);
    setTracking(ctx, '0px');

    ctx.font = `800 ${portrait ? 134 : 196}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#f4efe6';
    ctx.fillText('FORM', 60, portrait ? 56 : 60);

    let cursorY = portrait ? 212 : 286;

    const groups = categorizeExpressions(formSlot.resolvedExpressions);
    const totalCount = formSlot.resolvedExpressions.length;
    const cols = portrait ? (totalCount > 10 ? 3 : 2) : totalCount > 13 ? 3 : 2;
    const colW = cols === 3 ? 392 : 560;
    const fontSize = portrait
      ? totalCount > 16 ? 46 : totalCount > 10 ? 52 : 58
      : totalCount > 16 ? 42 : totalCount > 13 ? 46 : 54;
    const rowStep = portrait
      ? totalCount > 16 ? 70 : totalCount > 10 ? 78 : 86
      : totalCount > 16 ? 60 : totalCount > 13 ? 66 : 74;
    const groupGap = portrait ? (totalCount > 14 ? 26 : 34) : totalCount > 16 ? 26 : 36;

    let actBoxIdx = 0;

    for (const grp of groups) {
      setTracking(ctx, '4px');
      ctx.font = `700 ${portrait ? 30 : 28}px "Barlow Condensed", sans-serif`;
      ctx.fillStyle = 'rgba(200, 196, 212, 0.78)';
      ctx.fillText(grp.title, 64, cursorY);
      setTracking(ctx, '0px');
      cursorY += portrait ? 40 : 36;

      grp.items.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = 64 + col * colW;
        const y = cursorY + row * rowStep;
        const act = formSlot.activeExpSet.has(item.id);

        ctx.font = `800 ${fontSize}px "Barlow Condensed", sans-serif`;
        ctx.fillStyle = act ? '#fff8f0' : 'rgba(242, 240, 236, 0.66)';
        ctx.fillText(item.label, x, y);

        const tw = ctx.measureText(item.label).width;
        const bw = Math.min(colW - 14, Math.max(portrait ? 220 : 120, tw + 48));
        const bh = portrait ? rowStep - 4 : rowStep - 8;
        addHit(1, item.id, 'exp', w, h, x - 14, y - 8, bw, bh);

        const uvCx = (x + tw * 0.45) / w;
        const uvCy = 1.0 - (y + fontSize * 0.48) / h;
        expButtonUvMap.set(item.id, [uvCx, uvCy]);

        if (act && actBoxIdx < 12) {
          formActiveBoxes[actBoxIdx++].copy(toUvRect(w, h, x - 6, y - 2, tw + 12, fontSize + 4));
        }
      });

      const rows = Math.ceil(grp.items.length / cols);
      cursorY += rows * rowStep + groupGap;
    }
  }
});

function formatLocalScheduleTime(utcHour: number, utcMinute: number): string {
  const now = new Date();
  const sample = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), utcHour, utcMinute));
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(sample);
}

const s2PanelLayer = createCrispTex(1280, 1280, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(2);
  for (let i = 0; i < 12; i++) mediaActiveBoxes[i].set(-1, -1, -1, -1);

  const portrait = isPortraitViewport();
  const mediaCfg = getActiveMediaConfig();
  ctx.textBaseline = 'top';

  if (portrait) {
    // Full-width left-aligned mobile layout leaving clean lower slot (y=720..1240) for the 3D video slab
    ctx.textAlign = 'left';
    setTracking(ctx, '4px');
    ctx.font = '700 34px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(activePhase === 'predebut' ? 'PREVIEW AND BROADCAST' : 'VOICE SAMPLES AND SCHEDULE', 64, 18);
    setTracking(ctx, '0px');

    ctx.font = '800 132px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#f2f0ec';
    ctx.fillText('MEDIA', 60, 56);

    if (activePhase === 'predebut') {
      setTracking(ctx, '3px');
      ctx.font = '700 36px "Barlow Condensed", sans-serif';
      ctx.fillStyle = 'rgba(242, 240, 236, 0.65)';
      ctx.fillText('VOICE SAMPLES UNLOCK AT DEBUT', 64, 216);
      setTracking(ctx, '0px');
    } else {
      const cues = mediaCfg.voiceCues;
      const cueFont = cues.length > 3 ? 48 : 56;
      const cueGap = cues.length > 3 ? 42 : 58;
      let cueX = 64;
      let actIdx = 0;

      cues.forEach((cue) => {
        const isAct = activeCueId === cue.id;
        const barBaseY = 216 + cueFont * 0.50;
        const heights = isAct ? [14, 28, 18] : [10, 20, 13];
        ctx.save();
        ctx.strokeStyle = isAct ? '#c43a3e' : '#c8c4d4';
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        for (let b = 0; b < 3; b++) {
          const bx = cueX + b * 8;
          const bh = heights[b] * 0.5;
          ctx.beginPath();
          ctx.moveTo(bx, barBaseY - bh);
          ctx.lineTo(bx, barBaseY + bh);
          ctx.stroke();
        }
        ctx.restore();

        const labelX = cueX + 34;
        ctx.textAlign = 'left';
        ctx.font = `800 ${cueFont}px "Barlow Condensed", sans-serif`;
        ctx.fillStyle = isAct ? '#c43a3e' : '#f2f0ec';
        ctx.fillText(cue.label, labelX, 216);
        const cw = ctx.measureText(cue.label).width;
        const totalW = cw + 42;

        addHit(2, cue.id, 'voiceCue', w, h, cueX - 10, 204, totalW + 24, 82, { audioUrl: cue.audioUrl });
        if (isAct && actIdx < 12) {
          mediaActiveBoxes[actIdx++].copy(toUvRect(w, h, cueX - 12, 202, totalW + 28, 86));
        }
        cueX += totalW + cueGap;
      });
    }

    getActiveSchedule().slice(0, 4).forEach((row, i) => {
      const y = 324 + i * 74;
      const localTime = formatLocalScheduleTime(row.utcHour, row.utcMinute);

      ctx.textAlign = 'left';
      ctx.font = '800 46px "Barlow Condensed", sans-serif';
      ctx.fillStyle = '#c43a3e';
      ctx.fillText(row.day, 64, y);

      ctx.font = '800 46px "Barlow Condensed", sans-serif';
      ctx.fillStyle = '#c8c4d4';
      ctx.fillText(localTime, 195, y);

      ctx.textAlign = 'right';
      setTracking(ctx, '2px');
      ctx.font = '700 44px "Barlow Condensed", sans-serif';
      ctx.fillStyle = 'rgba(244, 239, 230, 0.90)';
      ctx.fillText(row.show, 1216, y + 2);
      setTracking(ctx, '0px');
    });
    return;
  }

  ctx.textAlign = 'right';

  setTracking(ctx, '4px');
  ctx.font = '700 38px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText(activePhase === 'predebut' ? 'PREVIEW AND BROADCAST' : 'VOICE SAMPLES AND SCHEDULE', 1200, 50);
  setTracking(ctx, '0px');

  ctx.font = '800 205px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f2f0ec';
  ctx.fillText('MEDIA', 1205, 95);

  if (activePhase === 'predebut') {
    setTracking(ctx, '3px');
    ctx.font = '700 36px "Barlow Condensed", sans-serif';
    ctx.fillStyle = 'rgba(242, 240, 236, 0.60)';
    ctx.fillText('VOICE SAMPLES UNLOCK AT DEBUT', 1200, 325);
    setTracking(ctx, '0px');
  } else {
    const cues = mediaCfg.voiceCues;
    const cueFont = cues.length > 3 ? 46 : 54;
    const cueGap = cues.length > 3 ? 46 : 64;
    let cueX = 1200;
    let actIdx = 0;

    [...cues].reverse().forEach((cue) => {
      const isAct = activeCueId === cue.id;
      ctx.textAlign = 'right';
      ctx.font = `800 ${cueFont}px "Barlow Condensed", sans-serif`;
      ctx.fillStyle = isAct ? '#c43a3e' : '#f2f0ec';
      ctx.fillText(cue.label, cueX, 324);
      const cw = ctx.measureText(cue.label).width;

      const iconRight = cueX - cw - 14;
      const barBaseY = 324 + cueFont * 0.50;
      const heights = isAct ? [14, 28, 18] : [10, 20, 13];
      ctx.save();
      ctx.strokeStyle = isAct ? '#c43a3e' : '#c8c4d4';
      ctx.lineWidth = 3.5;
      ctx.lineCap = 'round';
      for (let b = 0; b < 3; b++) {
        const bx = iconRight - (2 - b) * 8;
        const bh = heights[b] * 0.5;
        ctx.beginPath();
        ctx.moveTo(bx, barBaseY - bh);
        ctx.lineTo(bx, barBaseY + bh);
        ctx.stroke();
      }
      ctx.restore();

      const totalW = cw + 42;
      addHit(2, cue.id, 'voiceCue', w, h, cueX - totalW - 8, 312, totalW + 20, 74, { audioUrl: cue.audioUrl });
      if (isAct && actIdx < 12) {
        mediaActiveBoxes[actIdx++].copy(toUvRect(w, h, cueX - totalW - 12, 310, totalW + 26, 78));
      }
      cueX -= totalW + cueGap;
    });
  }

  getActiveSchedule().forEach((row, i) => {
    const y = 445 + i * 78;
    const localTime = formatLocalScheduleTime(row.utcHour, row.utcMinute);

    ctx.textAlign = 'left';
    ctx.font = '800 44px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c43a3e';
    ctx.fillText(row.day, 310, y);

    ctx.font = '800 44px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(localTime, 435, y);

    ctx.textAlign = 'right';
    setTracking(ctx, '2px');
    ctx.fillStyle = 'rgba(244, 239, 230, 0.88)';
    drawFittedText(ctx, row.show, 1200, y + 2, 610, 40, 28, 700, '"Barlow Condensed", sans-serif', 1);
    setTracking(ctx, '0px');
  });
});

const OFFICIAL_BRAND_PATHS: Record<string, string> = {
  youtube: 'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z',
  twitch: 'M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z',
  bilibili: 'M17.813 4.653h.854c1.51.054 2.769.578 3.773 1.574 1.004.995 1.524 2.249 1.56 3.76v7.36c-.036 1.51-.556 2.769-1.56 3.773s-2.262 1.524-3.773 1.56H5.333c-1.51-.036-2.769-.556-3.773-1.56S.036 18.858 0 17.347v-7.36c.036-1.511.556-2.765 1.56-3.76 1.004-.996 2.262-1.52 3.773-1.574h.774l-1.174-1.12a1.234 1.234 0 0 1-.373-.906c0-.356.124-.658.373-.907l.027-.027c.267-.249.573-.373.92-.373.347 0 .653.124.92.373L9.653 4.44c.071.071.134.142.187.213h4.267a.836.836 0 0 1 .16-.213l2.853-2.747c.267-.249.573-.373.92-.373.347 0 .662.151.929.4.267.249.391.551.391.907 0 .355-.124.657-.373.906zM5.333 7.24c-.746.018-1.373.276-1.88.773-.506.498-.769 1.13-.786 1.894v7.52c.017.764.28 1.395.786 1.893.507.498 1.134.756 1.88.773h13.334c.746-.017 1.373-.275 1.88-.773.506-.498.769-1.129.786-1.893v-7.52c-.017-.765-.28-1.396-.786-1.894-.507-.497-1.134-.755-1.88-.773zM8 11.107c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c0-.373.129-.689.386-.947.258-.257.574-.386.947-.386zm8 0c.373 0 .684.124.933.373.25.249.383.569.4.96v1.173c-.017.391-.15.711-.4.96-.249.25-.56.374-.933.374s-.684-.125-.933-.374c-.25-.249-.383-.569-.4-.96V12.44c.017-.391.15-.711.4-.96.249-.249.56-.373.933-.373z',
  x: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z',
  tiktok: 'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z',
  discord: 'M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z',
  fanbox: 'M4.935 0A4.924 4.924 0 0 0 0 4.935v14.13A4.924 4.924 0 0 0 4.935 24h14.13A4.924 4.924 0 0 0 24 19.065V4.935A4.924 4.924 0 0 0 19.065 0zm7.81 4.547c2.181 0 4.058.676 5.399 1.847a6.118 6.118 0 0 1 2.116 4.66c.005 1.854-.88 3.476-2.257 4.563-1.375 1.092-3.225 1.697-5.258 1.697-2.314 0-4.46-.842-4.46-.842v2.718c.397.116 1.048.365.635.779H5.79c-.41-.41.19-.65.644-.779V7.666c-1.053.81-1.593 1.51-1.868 2.031.315.462-.054.832-.517.518l-.622-.437c-.082-.573-.082-1.155.134-1.787 1.716-2.065 5.012-3.444 9.184-3.444zm-.168 1.54c-1.715 0-3.228.436-4.293 1.186v7.932s1.564.864 4.293.864c3.413 0 5.565-2.065 5.565-4.962 0-2.99-2.208-5.02-5.565-5.02z',
  pixiv: 'M4.935 0A4.924 4.924 0 0 0 0 4.935v14.13A4.924 4.924 0 0 0 4.935 24h14.13A4.924 4.924 0 0 0 24 19.065V4.935A4.924 4.924 0 0 0 19.065 0zm7.81 4.547c2.181 0 4.058.676 5.399 1.847a6.118 6.118 0 0 1 2.116 4.66c.005 1.854-.88 3.476-2.257 4.563-1.375 1.092-3.225 1.697-5.258 1.697-2.314 0-4.46-.842-4.46-.842v2.718c.397.116 1.048.365.635.779H5.79c-.41-.41.19-.65.644-.779V7.666c-1.053.81-1.593 1.51-1.868 2.031.315.462-.054.832-.517.518l-.622-.437c-.082-.573-.082-1.155.134-1.787 1.716-2.065 5.012-3.444 9.184-3.444zm-.168 1.54c-1.715 0-3.228.436-4.293 1.186v7.932s1.564.864 4.293.864c3.413 0 5.565-2.065 5.565-4.962 0-2.99-2.208-5.02-5.565-5.02z',
  bluesky: 'M12 10.8c-1.087-2.114-4.046-6.053-6.798-7.995C2.566.944 1.561 1.266.902 1.565.139 1.908 0 3.08 0 3.768c0 .69.378 5.65.624 6.479.815 2.736 3.713 3.66 6.383 3.364.136-.02.275-.039.415-.056-.138.022-.276.04-.415.056-3.912.58-7.387 2.005-2.83 7.078 5.013 5.19 6.87-1.113 7.823-4.308.953 3.195 2.05 9.271 7.733 4.308 4.267-4.308 1.172-6.498-2.74-7.078a8.741 8.741 0 0 1-.415-.056c.14.017.279.036.415.056 2.67.297 5.568-.628 6.383-3.364.246-.828.624-5.79.624-6.478 0-.69-.139-1.861-.902-2.206-.659-.298-1.664-.62-4.3 1.24C16.046 4.748 13.087 8.687 12 10.8Z',
  spotify: 'M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.72 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z',
  twitcasting: 'M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm0 3.2a6.8 6.8 0 0 1 6.8 6.8h-2.1a4.7 4.7 0 0 0-4.7-4.7V5.2zm0 3.4a3.4 3.4 0 0 1 3.4 3.4 3.4 3.4 0 0 1-3.4 3.4A3.4 3.4 0 0 1 8.6 12 3.4 3.4 0 0 1 12 8.6zm0 2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z',
  marshmallow: 'M4.8 4.2C7.4 2.8 16.6 2.8 19.2 4.2 21.2 5.3 21.8 8.5 21.8 12s-.6 6.7-2.6 7.8c-2.6 1.4-11.8 1.4-14.4 0C2.8 18.7 2.2 15.5 2.2 12s.6-6.7 2.6-7.8zM7.6 9.2c-1.1 0-1.9.9-1.9 2s.8 2 1.9 2 1.9-.9 1.9-2-.8-2-1.9-2zm8.8 0c-1.1 0-1.9.9-1.9 2s.8 2 1.9 2 1.9-.9 1.9-2-.8-2-1.9-2z',
  booth: 'M3.2 4.2L1.5 9.8c0 1.7 1.3 3 3 3 .9 0 1.7-.4 2.2-1 .5.6 1.3 1 2.2 1s1.7-.4 2.2-1c.5.6 1.3 1 2.2 1s1.7-.4 2.2-1c.5.6 1.3 1 2.2 1 1.7 0 3-1.3 3-3l-1.7-5.6H3.2zm.8 10.2V21h16v-6.6c-.7.3-1.5.5-2.3.5-1.1 0-2.2-.4-3-1.1-.8.7-1.9 1.1-3 1.1s-2.2-.4-3-1.1c-.8.7-1.9 1.1-3 1.1-.6 0-1.2-.1-1.7-.5z',
  niconico: 'M.478 7.043v9.914c0 1.434 1.163 2.596 2.596 2.596h1.61l1.24 2.15a.65.65 0 0 0 1.125 0l1.24-2.15h7.422l1.24 2.15a.65.65 0 0 0 1.125 0l1.24-2.15h1.61c1.433 0 2.596-1.162 2.596-2.596V7.043c0-1.434-1.163-2.597-2.596-2.597h-6.06l2.444-2.444a.65.65 0 0 0-.919-.92L12 4.446 8.609 1.082a.65.65 0 0 0-.92.92l2.445 2.444H3.074c-1.433 0-2.596 1.163-2.596 2.597z',
  kofi: 'M23.881 8.948c-.773-4.085-4.859-4.593-4.859-4.593H.723c-.604 0-.679.798-.679.798s-.082 7.324-.022 11.822c.164 2.424 2.586 2.672 2.586 2.672s8.267-.023 11.966-.049c2.438-.426 2.683-2.566 2.658-3.734 4.352.24 7.422-2.831 6.649-6.916zm-11.062 3.511c-1.246 1.453-4.011 3.976-4.011 3.976s-.121.119-.31.023c-.076-.057-.108-.09-.108-.09-.443-.441-3.368-3.049-4.034-3.954-.709-.965-1.041-2.7-.091-3.71.951-1.01 3.005-1.086 4.363.407 0 0 1.565-1.782 3.468-.963 1.904.82 1.832 3.011.723 4.311zm6.173.478c-.928.116-1.682.028-1.682.028V7.284h1.77s1.971.551 1.971 2.638c0 1.913-.985 2.667-2.059 3.015z',
  skeb: 'M12 2L2 12l10 10 10-10L12 2zm0 4.2L17.8 12 12 17.8 6.2 12 12 6.2z'
};

function drawPlatformIcon(ctx: CanvasRenderingContext2D, rawId: string, cx: number, cy: number): void {
  const id = rawId.toLowerCase();
  const pathStr = OFFICIAL_BRAND_PATHS[id] ?? OFFICIAL_BRAND_PATHS.booth;
  ctx.save();
  ctx.translate(cx - 21, cy - 21);
  ctx.scale(1.75, 1.75);
  ctx.fillStyle = '#f4efe6';
  ctx.fill(new Path2D(pathStr));
  ctx.restore();
}

const s3PanelLayer = createCrispTex(1280, 1280, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(3);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const portrait = isPortraitViewport();

  setTracking(ctx, '4px');
  ctx.font = `700 ${portrait ? 34 : 38}px "Barlow Condensed", sans-serif`;
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText('SANCTUARY', 64, portrait ? 18 : 48);
  setTracking(ctx, '0px');

  ctx.font = `800 ${portrait ? 136 : 205}px "Barlow Condensed", sans-serif`;
  ctx.fillStyle = '#f4efe6';
  ctx.fillText('LINKS', 60, portrait ? 56 : 92);

  ctx.font = `600 ${portrait ? 34 : 35}px "Barlow", "Zen Kaku Gothic New", sans-serif`;
  ctx.fillStyle = 'rgba(244, 239, 230, 0.86)';
  ctx.fillText(
    activeMode === 'duo'
      ? 'Official unit streams, shared broadcasts, and fan community.'
      : 'Official channels, live streams, and fan community.',
    64,
    portrait ? 210 : 314
  );

  const displayLinks = getActiveLinks().slice(0, 12);
  const rowsCount = Math.ceil(displayLinks.length / 2);
  const startY = portrait ? 326 : 432;
  const rowStep = portrait
    ? rowsCount <= 3 ? 168 : rowsCount === 4 ? 146 : rowsCount === 5 ? 124 : 108
    : rowsCount <= 3 ? 175 : rowsCount === 4 ? 148 : rowsCount === 5 ? 122 : 104;
  const linkFontSize = portrait
    ? rowsCount <= 3 ? 62 : rowsCount === 4 ? 56 : 48
    : rowsCount <= 3 ? 60 : rowsCount === 4 ? 54 : 46;

  displayLinks.forEach((lnk, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 96 + col * 565;
    const y = startY + row * rowStep;

    drawPlatformIcon(ctx, lnk.id, x, y);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f4efe6';
    const fittedLink = drawFittedText(ctx, lnk.label, x + 56, y + 2, 468, linkFontSize, 32, 800, '"Barlow Condensed", sans-serif', 1);

    addHit(3, lnk.id, 'link', w, h, x - 44, y - 52, Math.min(540, Math.max(portrait ? 360 : 200, fittedLink.width + 130)), 104, { url: lnk.url });
  });
});

function makePanel(tex: THREE.Texture, side: -1 | 1, parent: THREE.Object3D) {
  const mat = makeGlyphMaterial(tex, side);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  parent.add(mesh);
  return { mesh, mat };
}

const laterStagePanels = [
  makePanel(s1PanelLayer.tex, 1, talentUiGroup),
  makePanel(s2PanelLayer.tex, -1, talentUiGroup),
  makePanel(s3PanelLayer.tex, 1, talentUiGroup)
];

// 2-step progressive mipmap downscaler for silky anti-aliased anime portrait cards
const portraitMipCache = new Map<string, HTMLCanvasElement>();

function mountAntiAliasedPortrait(container: HTMLElement, srcUrl: string, targetW: number, targetH: number): void {
  const out = document.createElement('canvas');
  out.className = 'dn-icon-canvas';
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  out.width = Math.round(targetW * scale);
  out.height = Math.round(targetH * scale);
  container.appendChild(out);

  const drawFromMip = (srcCanvas: HTMLCanvasElement) => {
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const sr = srcCanvas.width / Math.max(1, srcCanvas.height);
    const dr = out.width / Math.max(1, out.height);
    let sx = 0;
    let sy = 0;
    let sw = srcCanvas.width;
    let sh = srcCanvas.height;
    if (sr > dr) {
      sw = srcCanvas.height * dr;
      sx = (srcCanvas.width - sw) * 0.5;
    } else {
      sh = srcCanvas.width / dr;
      sy = (srcCanvas.height - sh) * 0.25;
    }
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  };

  const cached = portraitMipCache.get(srcUrl);
  if (cached) {
    drawFromMip(cached);
    return;
  }

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    // Progressive halving pass (512 -> 256) eliminates jagged single-tap aliasing on anime lineart
    const mid = document.createElement('canvas');
    const stepW = Math.max(out.width, Math.round(img.naturalWidth * 0.5));
    const stepH = Math.max(out.height, Math.round(img.naturalHeight * 0.5));
    mid.width = stepW;
    mid.height = stepH;
    const mctx = mid.getContext('2d');
    if (mctx) {
      mctx.imageSmoothingEnabled = true;
      mctx.imageSmoothingQuality = 'high';
      mctx.drawImage(img, 0, 0, stepW, stepH);
      portraitMipCache.set(srcUrl, mid);
      drawFromMip(mid);
    }
  };
  img.src = srcUrl;
}

// Shared Chamfered Portrait Card Builder (Used identically by DUO & Agency Roster Toolbar)
function createChamferedPortraitCard(
  tal: TalentProfile,
  isActive: boolean,
  onClick: () => void,
  cardW = 108,
  cardH = 130
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `dn-card${isActive ? ' is-active' : ''}`;
  btn.setAttribute('aria-label', activePhase === 'predebut' ? 'Sealed Talent' : `${tal.firstName} ${tal.lastName}`);

  const clip = document.createElement('div');
  clip.className = 'dn-clip';

  if (tal.iconUrl) {
    mountAntiAliasedPortrait(clip, encodeAssetPath(tal.iconUrl), cardW, cardH);
  } else {
    const k = document.createElement('span');
    k.className = 'dn-kanji';
    k.textContent = tal.nativeFirst || tal.firstName.slice(0, 1);
    clip.appendChild(k);
  }

  if (activePhase === 'predebut') {
    const aura = document.createElement('span');
    aura.className = 'dn-seal-aura';
    clip.appendChild(aura);

    const makeNeonBand = (cls: string) => {
      const band = document.createElement('div');
      band.className = `dn-tape-band ${cls}`;
      const track = document.createElement('div');
      track.className = 'dn-tape-track';
      const phrase = 'SEALED        SEALED        SEALED        SEALED';
      const s1 = document.createElement('span');
      s1.textContent = phrase;
      const s2 = document.createElement('span');
      s2.textContent = phrase;
      track.appendChild(s1);
      track.appendChild(s2);
      band.appendChild(track);
      return band;
    };

    if (isPortrait) {
      // Single clean centered band on phone Pre-Debut avoids 3x overlapping animated neon marquee layers per card
      clip.appendChild(makeNeonBand('is-l2'));
    } else {
      clip.appendChild(makeNeonBand('is-l1'));
      clip.appendChild(makeNeonBand('is-l2'));
      clip.appendChild(makeNeonBand('is-l3'));
    }
  }
  btn.appendChild(clip);

  const frame = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  frame.setAttribute('class', 'dn-frame');
  frame.setAttribute('viewBox', '0 0 108 130');
  frame.setAttribute('preserveAspectRatio', 'none');
  frame.setAttribute('aria-hidden', 'true');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  poly.setAttribute('points', '15,0.75 107.25,0.75 107.25,115 93,129.25 0.75,129.25 0.75,15');
  frame.appendChild(poly);
  btn.appendChild(frame);

  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    onClick();
  });
  return btn;
}

// Frameless Chamfered Portrait Cards for DUO Mode (Directly under #top-right-nav)
const duoNotch = document.createElement('div');
duoNotch.id = 'duo-notch';
duoNotch.hidden = true;
document.body.appendChild(duoNotch);

const duoSwitcherRedraw = () => {
  const show = activeMode === 'duo' && !isHubView();
  duoNotch.hidden = !show;
  duoNotch.classList.toggle('is-predebut', activePhase === 'predebut');
  if (!show) return;

  const partners = getDuoPartners();
  duoNotch.innerHTML = '';
  partners.forEach((tal, idx) => {
    const card = createChamferedPortraitCard(tal, idx === duoActiveIdx, () => {
      switchDuoStagePartner(idx === 1 ? 1 : 0, false);
    });
    card.dataset.duoIdx = String(idx);
    duoNotch.appendChild(card);
  });
};

function syncDuoSwitcherActiveInPlace(): void {
  const cards = duoNotch.querySelectorAll<HTMLButtonElement>('.dn-card');
  if (cards.length !== 2) {
    duoSwitcherRedraw();
    return;
  }
  cards.forEach((c) => {
    c.classList.toggle('is-active', Number(c.dataset.duoIdx) === duoActiveIdx);
  });
}

function rebuildDuoSwitcher(): void {
  duoSwitcherRedraw();
}
rebuildDuoSwitcher();

// ============================================================================
// 4B. AGENCY MODE LAYER 1 COMPANY HUB PANELS (OVERVIEW, TALENTS, BROADCAST, OFFICIAL)
// ============================================================================
const hubOverviewLayer = createCrispTex(1680, 1140, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(10);
  for (let i = 0; i < 4; i++) hubFeaturedBoxes[i].set(-1, -1, -1, -1);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  // Enhanced Top Agency Kicker with generous breathing room above the 3D wordmark + architectural flanking hairlines
  const topText = SITE_CONFIG.agency.introSubtitle;
  setTracking(ctx, '11px');
  ctx.font = '800 44px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#e6e2dc';
  ctx.fillText(topText, w * 0.5, 6);
  setTracking(ctx, '0px');

  // Sole live 3D wordmark (`agencyHeroTitleMesh`) occupies y: ~102..282 with wide editorial breathing room above & below

  // Enhanced Bottom Unit Phrase — larger, bold architectural presence pushed cleanly lower with generous gap
  const unitText = SITE_CONFIG.agency.unit;
  setTracking(ctx, '13px');
  ctx.font = '800 62px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#e0484c';
  ctx.fillText(unitText, w * 0.5, 324);
  setTracking(ctx, '0px');

  // Subtle architectural divider separating masthead from 2-column executive body
  ctx.strokeStyle = 'rgba(200, 196, 212, 0.18)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(90, 416);
  ctx.lineTo(w - 90, 416);
  ctx.stroke();

  // Left Editorial Column: Grounded Agency Overview & Focus Pillars
  ctx.textAlign = 'left';
  setTracking(ctx, '4px');
  ctx.font = '700 26px "Barlow Condensed", sans-serif';
  ctx.fillStyle = 'rgba(200, 196, 212, 0.78)';
  ctx.fillText((SITE_CONFIG.agency.overviewHeading || `ABOUT ${SITE_CONFIG.agency.name}`).toUpperCase(), 90, 468);
  setTracking(ctx, '0px');

  let leftY = 516;
  ctx.font = '600 34px "Barlow", "Zen Kaku Gothic New", sans-serif';
  ctx.fillStyle = 'rgba(244, 239, 230, 0.90)';
  for (const line of SITE_CONFIG.agency.introSummary) {
    leftY = drawWrappedLines(ctx, line, 90, leftY, 720, 50) + 16;
  }

  const pillars =
    Array.isArray(SITE_CONFIG.agency.pillars) && SITE_CONFIG.agency.pillars.length > 0
      ? SITE_CONFIG.agency.pillars.slice(0, 4)
      : [
          { label: 'MANAGEMENT', value: 'FULL TALENT SUPPORT AND SCHEDULING' },
          { label: 'MUSIC', value: 'ORIGINAL SINGLES, COVERS, AND LIVE SETS' },
          { label: 'EVENTS', value: 'GLOBAL STREAMS AND OFFICIAL MERCHANDISE' }
        ];
  let py = Math.max(leftY + 34, 768);
  for (const pl of pillars) {
    setTracking(ctx, '3px');
    ctx.fillStyle = 'rgba(244, 239, 230, 0.46)';
    drawFittedText(ctx, pl.label, 90, py, 152, 24, 18, 700, '"Barlow Condensed", sans-serif', 1);
    setTracking(ctx, '0px');
    ctx.fillStyle = '#f4efe6';
    drawFittedText(ctx, pl.value, 256, py - 4, 574, 34, 24, 800, '"Barlow Condensed", sans-serif', 1);
    py += 68;
  }

  // Vertical architectural hairline between overview and agency metrics
  ctx.strokeStyle = 'rgba(244, 239, 230, 0.12)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(860, 466);
  ctx.lineTo(860, 996);
  ctx.stroke();

  // Right Column: Structured 2x3 Executive Agency Metrics Ledger
  const specs = SITE_CONFIG.agency.overviewSpecs.slice(0, 6);
  let fIdx = 0;
  specs.forEach((sp, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = 920 + col * 360;
    const y = 472 + row * 176;

    setTracking(ctx, '3px');
    ctx.fillStyle = 'rgba(244, 239, 230, 0.46)';
    drawFittedText(ctx, sp.label, x, y, 330, 26, 20, 700, '"Barlow Condensed", sans-serif', 1);
    setTracking(ctx, '0px');

    const val = sp.label === 'TALENTS' ? `${resolvedTalents.length} ACTIVE` : sp.value;
    ctx.fillStyle = sp.featured ? '#c8c4d4' : '#f2f0ec';
    const fittedSpec = drawFittedText(ctx, val, x, y + 34, 330, 50, 30, 800, '"Barlow Condensed", sans-serif', 2);

    if (sp.featured && fIdx < 4) {
      hubFeaturedBoxes[fIdx++].copy(toUvRect(w, h, x - 14, y + 30, fittedSpec.width + 28, Math.max(72, fittedSpec.height + 16)));
    }
  });
});
const hubOverviewMat = makeGlyphMaterial(hubOverviewLayer.tex, -1);
hubOverviewMat.uniforms.uSoftFade.value = 1.0;
const hubOverviewMesh = new THREE.Mesh(new THREE.PlaneGeometry(1680 / 1140, 1), hubOverviewMat);
hubUiGroup.add(hubOverviewMesh);

// Agency Intro Subtitles: Commanding, generously legible during the 1.65s opening hold, then cleanly dissolving before launch
const agencyIntroSubLayer = createCrispTex(1800, 620, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  setTracking(ctx, '9px');
  ctx.font = '700 54px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText(SITE_CONFIG.agency.introSubtitle, w * 0.5, h * 0.18);
  setTracking(ctx, '0px');

  setTracking(ctx, '11px');
  ctx.font = '800 68px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c43a3e';
  ctx.fillText(SITE_CONFIG.agency.unit, w * 0.5, h * 0.86);
  setTracking(ctx, '0px');
});
function makeAgencyTitleMaterial(tex: THREE.Texture, trailFactor: number, additive = false, extrude = 1.0) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: TYPO_VERT,
    fragmentShader: AGENCY_PORTAL_GATE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTex: { value: tex },
      uVis: { value: 0 },
      uGlow: { value: 0 },
      uTrailFactor: { value: trailFactor },
      uImpact: { value: 0 },
      uTime: { value: 0 },
      uAirSpeed: { value: 0 },
      uExtrude: { value: extrude },
      uAccentA: { value: new THREE.Color('#d6b26b') },
      uAccentB: { value: new THREE.Color('#c8373b') }
    }
  });
}

const agencyIntroSubMat = makeAgencyTitleMaterial(agencyIntroSubLayer.tex, 0, false, 0.25);
const agencyIntroSubMesh = new THREE.Mesh(new THREE.PlaneGeometry(1800 / 620, 1), agencyIntroSubMat);
agencyIntroSubMesh.visible = false;
hubUiGroup.add(agencyIntroSubMesh);

// Dedicated Ultra-HD (3600x1240 on desktop) Agency Logo Texture — ZERO pixelation exclusively for the Agency wordmark!
const agencyIntroLayer = (() => {
  const w = 1800;
  const h = 620;
  const ss = isLowPowerDevice ? 1.25 : 2.0;
  const c = document.createElement('canvas');
  c.width = Math.round(w * ss);
  c.height = Math.round(h * ss);
  const ctx = c.getContext('2d')!;
  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = maxAniso;
  allTexturesToPrewarm.push(tex);
  const redraw = () => {
    ctx.setTransform(ss, 0, 0, ss, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    setTracking(ctx, '8px');
    const titleText = SITE_CONFIG.agency.name;
    let fontSize = 260;
    ctx.font = `800 ${fontSize}px "Barlow Condensed", sans-serif`;
    const measuredW = ctx.measureText(titleText).width;
    if (measuredW > w - 120) {
      fontSize = Math.max(158, Math.floor(fontSize * ((w - 120) / Math.max(1, measuredW))));
      ctx.font = `800 ${fontSize}px "Barlow Condensed", sans-serif`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillText(titleText, w * 0.5, h * 0.49);
    setTracking(ctx, '0px');
    tex.needsUpdate = true;
  };
  return { tex, redraw, canvas: c, ctx };
})();

// 4 tightly-spaced ethereal additive energy afterimage echoes trailing cleanly behind the ascending title
const agencyTitleTrails = Array.from({ length: 4 }, (_, idx) => {
  const trailFactor = (idx + 1) / 4;
  const mat = makeAgencyTitleMaterial(agencyIntroLayer.tex, trailFactor, true, 0.0);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1800 / 620, 1), mat);
  mesh.visible = false;
  hubUiGroup.add(mesh);
  return { mesh, mat, trailFactor };
});

// The ONE sole Agency Title that launches through the portal and locks permanently into Stage 0 (OVERVIEW)
const agencyHeroTitleMat = makeAgencyTitleMaterial(agencyIntroLayer.tex, 0, false, 1.0);
const agencyHeroTitleMesh = new THREE.Mesh(new THREE.PlaneGeometry(1800 / 620, 1), agencyHeroTitleMat);
agencyHeroTitleMesh.visible = false;
hubUiGroup.add(agencyHeroTitleMesh);

// Agency Stage 1 (TALENTS): Live Talent Panel Under the Left-Side Chamfered Card Toolbar
let agencyPageStart = 0;
let agencyHubSubTab: 'identity' | 'notes' = 'identity';
let pendingAgencyTab: 'identity' | 'notes' | null = null;
let agencyTabPhase: 'idle' | 'out' | 'in' = 'idle';
let agencyTabTimer = 0;
let agencySwapDissolve = 1.0;
const agencyFeaturedBoxes = makeVec4Slots(4);
const agencySealedBoxes = makeVec4Slots(8);

function getAgencyToolbarPageSize(): number {
  return Math.min(6, Math.max(3, resolvedTalents.length));
}

const hubTalentsInfoLayer = createCrispTex(1280, 1180, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(14);
  for (let i = 0; i < 4; i++) agencyFeaturedBoxes[i].set(-1, -1, -1, -1);
  for (let i = 0; i < 8; i++) agencySealedBoxes[i].set(-1, -1, -1, -1);

  const tal = resolvedTalents[activeTalentIdx] ?? resolvedTalents[0];
  if (!tal) return;

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  setTracking(ctx, '4px');
  ctx.font = '800 38px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8373b';
  const agKicker =
    activePhase === 'predebut'
      ? `DEBUT REVEAL   ${getCountdownString()}`
      : tal.unitTitle || `${SITE_CONFIG.agency.name}   ${SITE_CONFIG.agency.unit}`;
  ctx.fillText(agKicker, 40, 2);
  setTracking(ctx, '0px');

  const fullNameStr = `${tal.firstName} ${tal.lastName}`.trim();
  const hasNative = Boolean(tal.nativeFirst || tal.nativeLast);
  ctx.fillStyle = '#f4efe6';
  const fittedName = drawFittedText(ctx, fullNameStr, 36, 40, hasNative ? 840 : 1200, 112, 64, 800, '"Barlow Condensed", sans-serif', 1);
  let featIdx = 0;
  if (hasNative) {
    const jpText = `${tal.nativeFirst}${tal.nativeLast}`;
    const jpX = Math.min(920, 74 + fittedName.width);
    setTracking(ctx, '6px');
    ctx.fillStyle = '#c8c4d4';
    const fittedJp = drawFittedText(ctx, jpText, jpX, 66, Math.max(180, w - jpX - 24), 68, 42, 800, '"M PLUS 1", "Zen Kaku Gothic New", sans-serif', 1);
    setTracking(ctx, '0px');
    if (featIdx < 4) {
      agencyFeaturedBoxes[featIdx++].copy(toUvRect(w, h, jpX - 12, 58, fittedJp.width + 24, 88));
    }
  }

  const tabY = 172;
  ctx.font = '800 46px "Barlow Condensed", sans-serif';
  const tabs = [
    { id: 'ag_identity', label: 'IDENTITY', action: 'agencyTab' as const, active: agencyHubSubTab === 'identity' },
    { id: 'ag_notes', label: 'TAGS & NOTES', action: 'agencyTab' as const, active: agencyHubSubTab === 'notes' },
    { id: 'ag_open_full', label: 'OPEN FULL SHOWCASE', action: 'enterTalentShowcase' as const, active: false }
  ];
  let tx = 40;
  for (const tb of tabs) {
    ctx.fillStyle =
      tb.action === 'enterTalentShowcase'
        ? '#c43a3e'
        : tb.active
        ? '#f2f0ec'
        : 'rgba(242, 240, 236, 0.40)';
    ctx.fillText(tb.label, tx, tabY);
    const tw = ctx.measureText(tb.label).width;
    addHit(14, tb.id, tb.action, w, h, tx - 14, tabY - 10, tw + 28, 62);
    tx += tw + 68;
  }

  let cursorY = 262;
  let sealIdx = 0;

  if (agencyHubSubTab === 'identity') {
    const briefLine = (tal.shortBio && tal.shortBio.trim()) || tal.bio?.[0] || '';
    if (briefLine) {
      const longBrief = briefLine.length > 150;
      ctx.font = `600 ${longBrief ? 31 : 35}px "Barlow", "Zen Kaku Gothic New", sans-serif`;
      ctx.fillStyle = 'rgba(242, 240, 236, 0.90)';
      cursorY = drawWrappedLines(ctx, briefLine, 40, cursorY, 1200, longBrief ? 42 : 48);
      cursorY += longBrief ? 24 : 32;
    }

    const allSpecs =
      activePhase === 'predebut'
        ? [
            ...(tal.specs ?? []).filter((s) => (s.revealPhase ?? 'always') === 'always'),
            ...(tal.specs ?? []).filter((s) => s.revealPhase === 'live')
          ]
        : (tal.specs ?? []);

    const shownSpecs = allSpecs.slice(0, 8);
    const agRows = Math.max(1, Math.ceil(shownSpecs.length / 2));
    const agRowGap = Math.min(146, Math.floor(Math.max(400, h - cursorY - 26) / agRows));
    const agColMaxW = 566;

    shownSpecs.forEach((sp, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 40 + col * 610;
      const y = cursorY + row * agRowGap;
      const locked = activePhase === 'predebut' && sp.revealPhase === 'live';

      setTracking(ctx, '3px');
      ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
      drawFittedText(ctx, sp.label, x, y, agColMaxW, 28, 20, 700, '"Barlow Condensed", sans-serif', 1);
      setTracking(ctx, '0px');

      const valText = locked ? 'SEALED UNTIL DEBUT' : sp.value;
      ctx.fillStyle = locked ? 'rgba(196, 58, 62, 0.84)' : sp.featured ? '#c8c4d4' : '#f2f0ec';
      const fitted = drawFittedText(
        ctx,
        valText,
        x,
        y + 32,
        agColMaxW,
        locked ? 38 : 54,
        locked ? 28 : 32,
        800,
        '"Barlow Condensed", sans-serif',
        agRowGap >= 126 ? 2 : 1
      );

      if (locked && sealIdx < 8) {
        agencySealedBoxes[sealIdx++].copy(toUvRect(w, h, x - 12, y + 26, fitted.width + 24, Math.max(62, fitted.height + 16)));
      } else if (!locked && sp.featured && featIdx < 4) {
        agencyFeaturedBoxes[featIdx++].copy(toUvRect(w, h, x - 14, y + 24, fitted.width + 28, Math.max(70, fitted.height + 18)));
      }
    });
  } else {
    for (const tr of (tal.traits ?? []).slice(0, 3)) {
      const locked = activePhase === 'predebut' && tr.revealPhase === 'live';
      setTracking(ctx, '3px');
      ctx.font = '700 28px "Barlow Condensed", sans-serif';
      ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
      ctx.fillText(tr.label, 40, cursorY);
      setTracking(ctx, '0px');

      const valText = locked ? 'SEALED UNTIL DEBUT' : tr.value;
      ctx.font = locked ? '800 38px "Barlow Condensed", sans-serif' : '600 35px "Barlow", "Zen Kaku Gothic New", sans-serif';
      ctx.fillStyle = locked ? 'rgba(200, 55, 59, 0.78)' : '#f4efe6';
      cursorY = drawWrappedLines(ctx, valText, 40, cursorY + 34, 1200, 48) + 28;
    }
    cursorY += 20;
    (tal.hashtags ?? []).slice(0, 4).forEach((ht, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = 40 + col * 610;
      const y = cursorY + row * 120;
      setTracking(ctx, '3px');
      ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
      drawFittedText(ctx, ht.label, x, y, 566, 28, 20, 700, '"Barlow Condensed", sans-serif', 1);
      setTracking(ctx, '0px');
      ctx.fillStyle = '#c8c4d4';
      drawFittedText(ctx, ht.tag, x, y + 32, 566, 52, 32, 800, '"Barlow Condensed", sans-serif', 1);
    });
  }
});
const hubTalentsInfoMat = makeGlyphMaterial(hubTalentsInfoLayer.tex, -1);
hubTalentsInfoMat.uniforms.uTabHeaderCut.value = 0.805;
hubTalentsInfoMat.uniforms.uSoftFade.value = 1.0;
const hubTalentsInfoMesh = new THREE.Mesh(new THREE.PlaneGeometry(1280 / 1180, 1), hubTalentsInfoMat);
hubUiGroup.add(hubTalentsInfoMesh);

// Unified Left-Side Chamfered Portrait Toolbar for Agency Stage 1 (Same exact card craft as DUO!)
const agencyRosterBar = document.createElement('div');
agencyRosterBar.id = 'agency-roster-bar';
agencyRosterBar.hidden = true;
document.body.appendChild(agencyRosterBar);

const makeAgencyPagerBtn = (dir: -1 | 1) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ag-pager-btn';
  b.setAttribute('aria-label', dir < 0 ? 'Previous talents' : 'Next talents');
  b.innerHTML =
    dir < 0
      ? '<svg viewBox="0 0 18 36"><polyline points="14,3 4,18 14,33"></polyline></svg>'
      : '<svg viewBox="0 0 18 36"><polyline points="4,3 14,18 4,33"></polyline></svg>';
  b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const pageSize = getAgencyToolbarPageSize();
    const total = resolvedTalents.length;
    if (total <= pageSize) return;
    const nextStart = agencyPageStart + dir * pageSize;
    agencyPageStart =
      nextStart < 0
        ? Math.max(0, Math.floor((total - 1) / pageSize) * pageSize)
        : nextStart >= total
        ? 0
        : nextStart;
    hubRosterRedraw();
  });
  return b;
};

const hubRosterRedraw = () => {
  const show = isHubView();
  agencyRosterBar.hidden = !show;
  agencyRosterBar.classList.toggle('is-predebut', activePhase === 'predebut');
  if (!show) return;

  const pageSize = getAgencyToolbarPageSize();
  const total = resolvedTalents.length;
  if (agencyPageStart >= total) agencyPageStart = 0;

  agencyRosterBar.innerHTML = '';
  const showPagers = total > pageSize;
  if (showPagers) agencyRosterBar.appendChild(makeAgencyPagerBtn(-1));

  for (let slot = 0; slot < pageSize; slot++) {
    const talIdx = agencyPageStart + slot;
    const tal = resolvedTalents[talIdx];
    if (!tal) continue;
    const card = createChamferedPortraitCard(
      tal,
      talIdx === activeTalentIdx,
      () => {
        void switchAgencyHubTalent(talIdx);
      },
      98,
      116
    );
    card.dataset.talIdx = String(talIdx);
    agencyRosterBar.appendChild(card);
  }

  if (showPagers) agencyRosterBar.appendChild(makeAgencyPagerBtn(1));
};

function syncAgencyRosterActiveInPlace(): void {
  const cards = agencyRosterBar.querySelectorAll<HTMLButtonElement>('.dn-card');
  if (cards.length === 0) {
    hubRosterRedraw();
    return;
  }
  cards.forEach((c) => {
    c.classList.toggle('is-active', Number(c.dataset.talIdx) === activeTalentIdx);
  });
}

function rebuildAgencyRosterStrip(): void {
  hubRosterRedraw();
}

rebuildAgencyRosterStrip();

let broadcastCategoryFilter: string = 'ALL';

function getBroadcastCategories(): string[] {
  const seen = new Set<string>(['ALL']);
  const cats: string[] = ['ALL'];
  for (const n of SITE_CONFIG.agency.news ?? []) {
    const c = String(n.category || '').trim().toUpperCase();
    if (c && !seen.has(c)) {
      seen.add(c);
      cats.push(c);
    }
  }
  if (cats.length === 1) {
    cats.push('NEWS', 'MUSIC', 'AUDITION');
  }
  return cats;
}

const hubBroadcastLayer = createCrispTex(1280, 1280, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(12);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  setTracking(ctx, '4px');
  ctx.font = '700 34px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText('ANNOUNCEMENTS AND AUDITIONS', 54, 34);
  setTracking(ctx, '0px');

  ctx.font = '800 176px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f2f0ec';
  ctx.fillText('BROADCAST', 48, 72);

  // Interactive Press Category Filter Tabs (dynamically synced with configured news categories incl. EVENT/NEWS/MUSIC/AUDITION)
  const filters = getBroadcastCategories();
  if (!filters.includes(broadcastCategoryFilter)) broadcastCategoryFilter = 'ALL';
  let fx = 54;
  const fy = 268;
  const tabGap = filters.length > 5 ? 28 : filters.length > 4 ? 38 : 52;
  ctx.font = `800 ${filters.length > 5 ? 32 : 36}px "Barlow Condensed", sans-serif`;
  for (const f of filters) {
    const isAct = broadcastCategoryFilter === f;
    ctx.fillStyle = isAct ? '#f2f0ec' : 'rgba(242, 240, 236, 0.38)';
    ctx.fillText(f, fx, fy);
    const fw = ctx.measureText(f).width;
    addHit(12, `bfilter_${f}`, 'broadcastFilter', w, h, fx - 12, fy - 8, fw + 24, 52);
    fx += fw + tabGap;
  }

  const allNews = SITE_CONFIG.agency.news;
  const filtered =
    broadcastCategoryFilter === 'ALL'
      ? allNews
      : allNews.filter((n) => String(n.category || '').trim().toUpperCase() === broadcastCategoryFilter);
  const list = filtered.length > 0 ? filtered.slice(0, 4) : allNews.slice(0, 4);

  let y = 346;
  for (const item of list) {
    ctx.strokeStyle = 'rgba(242, 240, 236, 0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(54, y - 14);
    ctx.lineTo(1180, y - 14);
    ctx.stroke();

    setTracking(ctx, '3px');
    ctx.font = '800 28px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c43a3e';
    ctx.fillText(item.date, 54, y);

    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(item.category, 198, y);
    setTracking(ctx, '0px');

    ctx.font = '700 38px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#f2f0ec';
    y = drawWrappedLines(ctx, item.headline, 54, y + 34, 1120, 44) + 30;
  }

  y = Math.max(y + 18, 846);
  ctx.strokeStyle = 'rgba(200, 196, 212, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(54, y - 18);
  ctx.lineTo(1180, y - 18);
  ctx.stroke();

  setTracking(ctx, '4px');
  ctx.font = '800 40px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f2f0ec';
  ctx.fillText(SITE_CONFIG.agency.auditionTitle, 54, y);
  setTracking(ctx, '0px');

  ctx.font = '600 32px "Barlow", "Zen Kaku Gothic New", sans-serif';
  ctx.fillStyle = 'rgba(242, 240, 236, 0.84)';
  const endAudY = drawWrappedLines(ctx, SITE_CONFIG.agency.auditionBody, 54, y + 52, 1120, 44);

  const rolesLine = SITE_CONFIG.agency.auditionRoles?.trim();
  let ctaY = endAudY + 28;
  if (rolesLine) {
    setTracking(ctx, '4px');
    ctx.font = '700 26px "Barlow Condensed", sans-serif';
    ctx.fillStyle = 'rgba(164, 170, 194, 0.92)';
    ctx.fillText(rolesLine.toUpperCase(), 54, endAudY + 20);
    setTracking(ctx, '0px');
    ctaY = endAudY + 72;
  }

  const audUrl = SITE_CONFIG.agency.auditionUrl?.trim();
  if (audUrl) {
    const subCta = (SITE_CONFIG.agency.auditionCtaLabel || 'SUBMIT APPLICATION').toUpperCase();
    setTracking(ctx, '4px');
    ctx.font = '800 38px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#e0484c';
    ctx.fillText(subCta, 54, ctaY);
    const subW = ctx.measureText(subCta).width;
    setTracking(ctx, '0px');
    addHit(12, 'hub_audition_apply', 'link', w, h, 40, ctaY - 8, subW + 32, 60, { url: audUrl });
  }
});
const hubBroadcastMat = makeGlyphMaterial(hubBroadcastLayer.tex, -1);
hubBroadcastMat.uniforms.uSoftFade.value = 1.0;
const hubBroadcastMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), hubBroadcastMat);
hubUiGroup.add(hubBroadcastMesh);

// Right-Column Live Aggregated Agency Schedule directly beneath the 3D PV Monitor on Stage 2
function getLocalTzLabel(): string {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date());
    const tz = parts.find((p) => p.type === 'timeZoneName')?.value;
    return tz ? `LOCAL TIME (${tz.toUpperCase()})` : 'LOCAL TIME';
  } catch {
    return 'LOCAL TIME';
  }
}

function getAgencyWeeklySchedule(): Array<{ day: string; utcHour: number; utcMinute: number; talent: string; show: string }> {
  const combined: Array<{ day: string; utcHour: number; utcMinute: number; talent: string; show: string }> = [];
  const usedSlots = new Set<string>();
  for (const tal of resolvedTalents) {
    const slots = tal.schedule ?? [];
    if (slots.length === 0) continue;
    const picked = slots.find((s) => !usedSlots.has(`${s.day}:${s.utcHour}:${s.utcMinute}`)) || slots[0];
    usedSlots.add(`${picked.day}:${picked.utcHour}:${picked.utcMinute}`);
    combined.push({
      day: picked.day,
      utcHour: picked.utcHour,
      utcMinute: picked.utcMinute,
      talent: `${tal.firstName} ${tal.lastName}`.trim(),
      show: picked.show
    });
  }
  const dayOrder: Record<string, number> = { MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6, SUN: 7 };
  combined.sort((a, b) => {
    const ka = (dayOrder[a.day] ?? 9) * 1440 + a.utcHour * 60 + a.utcMinute;
    const kb = (dayOrder[b.day] ?? 9) * 1440 + b.utcHour * 60 + b.utcMinute;
    return ka - kb;
  });
  return combined.slice(0, 5);
}

const hubBroadcastRightLayer = createCrispTex(1280, 620, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(15);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  setTracking(ctx, '4px');
  ctx.font = '700 28px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText('WEEKLY STREAM SCHEDULE', 20, 14);

  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(242, 240, 236, 0.46)';
  ctx.fillText(getLocalTzLabel(), w - 20, 14);
  setTracking(ctx, '0px');

  ctx.strokeStyle = 'rgba(200, 196, 212, 0.22)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(20, 58);
  ctx.lineTo(w - 20, 58);
  ctx.stroke();

  const rows = getAgencyWeeklySchedule();
  const rowStep = rows.length > 4 ? 102 : 114;
  rows.forEach((row, i) => {
    const y = 88 + i * rowStep;
    const localTime = formatLocalScheduleTime(row.utcHour, row.utcMinute);

    ctx.textAlign = 'left';
    ctx.font = '800 38px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c43a3e';
    ctx.fillText(row.day, 20, y);

    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(localTime, 126, y);

    ctx.fillStyle = '#f2f0ec';
    drawFittedText(ctx, row.talent, 260, y, 360, 38, 28, 800, '"Barlow Condensed", sans-serif', 1);

    ctx.textAlign = 'right';
    setTracking(ctx, '2px');
    ctx.fillStyle = 'rgba(242, 240, 236, 0.72)';
    drawFittedText(ctx, row.show, w - 20, y + 3, 560, 34, 24, 700, '"Barlow Condensed", sans-serif', 1);
    setTracking(ctx, '0px');

    if (i < rows.length - 1) {
      ctx.strokeStyle = 'rgba(242, 240, 236, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(20, y + Math.round(rowStep * 0.72));
      ctx.lineTo(w - 20, y + Math.round(rowStep * 0.72));
      ctx.stroke();
    }
  });
});
const hubBroadcastRightMat = makeGlyphMaterial(hubBroadcastRightLayer.tex, 1);
hubBroadcastRightMat.uniforms.uSoftFade.value = 1.0;
const hubBroadcastRightMesh = new THREE.Mesh(new THREE.PlaneGeometry(1280 / 620, 1), hubBroadcastRightMat);
hubUiGroup.add(hubBroadcastRightMesh);

const hubOfficialLayer = createCrispTex(1680, 1140, (ctx, w, h) => {
  ctx.clearRect(0, 0, w, h);
  clearStageHits(13);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  setTracking(ctx, '5px');
  ctx.font = '700 34px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#c8c4d4';
  ctx.fillText(SITE_CONFIG.agency.name, 90, 62);
  setTracking(ctx, '0px');

  ctx.font = '800 184px "Barlow Condensed", sans-serif';
  ctx.fillStyle = '#f4efe6';
  ctx.fillText('OFFICIAL', 84, 102);

  // Left Column: Real Agency Contact Desks, Sponsorships & Guidelines
  const deskItems =
    Array.isArray(SITE_CONFIG.agency.inquiries) && SITE_CONFIG.agency.inquiries.length > 0
      ? SITE_CONFIG.agency.inquiries.slice(0, 4)
      : [
          {
            title: 'BUSINESS AND SPONSORSHIPS',
            body: 'For brand partnerships, event appearances, and commercial licensing.',
            contact: 'business@v-unit.jp',
            url: 'mailto:business@v-unit.jp'
          },
          {
            title: 'TALENT AUDITIONS',
            body: 'Second Generation applications are reviewed on a rolling basis.',
            contact: 'auditions@v-unit.jp',
            url: 'mailto:auditions@v-unit.jp'
          },
          {
            title: 'FAN WORKS AND PRESS',
            body: 'Non-commercial fan art, stream clips, and press coverage are welcome with talent credit.',
            contact: 'press@v-unit.jp',
            url: 'mailto:press@v-unit.jp'
          }
        ];

  let dy = 340;
  deskItems.forEach((item, idx) => {
    setTracking(ctx, '3px');
    ctx.font = '700 28px "Barlow Condensed", sans-serif';
    ctx.fillStyle = '#c8c4d4';
    ctx.fillText(item.title.toUpperCase(), 90, dy);
    setTracking(ctx, '0px');

    ctx.font = '600 32px "Barlow", "Zen Kaku Gothic New", sans-serif';
    ctx.fillStyle = 'rgba(244, 239, 230, 0.86)';
    let nextY = drawWrappedLines(ctx, item.body, 90, dy + 38, 690, 44);

    if (item.contact && item.contact.trim()) {
      const cText = item.contact.trim();
      ctx.font = '700 30px "Barlow", sans-serif';
      ctx.fillStyle = '#e0484c';
      ctx.fillText(cText, 90, nextY + 10);
      const cw = ctx.measureText(cText).width;
      const targetUrl = (item.url || (cText.includes('@') ? `mailto:${cText}` : '')).trim();
      if (targetUrl) {
        addHit(13, `hub_inquiry_${idx}`, 'link', w, h, 80, nextY + 4, cw + 24, 46, { url: targetUrl });
      }
      nextY += 54;
    }

    dy = nextY + 44;
  });

  // Architectural Hairline Separator
  ctx.strokeStyle = 'rgba(200, 196, 212, 0.18)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(854, 120);
  ctx.lineTo(854, 980);
  ctx.stroke();

  // Right Column: Balanced Official Channels Directory (zero orphan rows!)
  setTracking(ctx, '4px');
  ctx.font = '700 28px "Barlow Condensed", sans-serif';
  ctx.fillStyle = 'rgba(244, 239, 230, 0.50)';
  ctx.fillText('OFFICIAL CHANNELS', 930, 128);
  setTracking(ctx, '0px');

  const links = SITE_CONFIG.agency.officialLinks.slice(0, 8);
  const useTwoCol = links.length > 6;
  const startY = 236;
  const rowStep = useTwoCol ? 156 : Math.min(144, Math.floor(740 / Math.max(1, links.length)));
  const linkFont = useTwoCol ? 48 : 56;

  links.forEach((lnk, i) => {
    const col = useTwoCol ? i % 2 : 0;
    const row = useTwoCol ? Math.floor(i / 2) : i;
    const x = 964 + col * 360;
    const y = startY + row * rowStep;

    drawPlatformIcon(ctx, lnk.id, x, y);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${linkFont}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = '#f4efe6';
    ctx.fillText(lnk.label, x + 56, y + 2);

    const tw = ctx.measureText(lnk.label).width;
    addHit(13, `hub_link_${lnk.id}_${i}`, 'link', w, h, x - 40, y - 46, Math.min(620, tw + 120), 92, {
      url: lnk.url
    });
  });
});
const hubOfficialMat = makeGlyphMaterial(hubOfficialLayer.tex, 1);
hubOfficialMat.uniforms.uSoftFade.value = 1.0;
const hubOfficialMesh = new THREE.Mesh(new THREE.PlaneGeometry(1680 / 1140, 1), hubOfficialMat);
hubUiGroup.add(hubOfficialMesh);

let videoRightX = 0.92;
let videoRightY = -SECTION_STEP_Y - 0.44;
let videoLeftX = -0.82;
let videoLeftY = -2 * SECTION_STEP_Y - 0.58;
let hubVideoX = 0.88;
let hubVideoY = -2 * SECTION_STEP_Y;
let portraitPanelTopNorm = 0.50;

function layoutMargins(): void {
  const halfH = Math.tan(THREE.MathUtils.degToRad(BASE_FOV * 0.5)) * uiCam.position.z;
  // Cap editorial content frame cleanly on ultrawide (21:9) while keeping 720p/1080p/2K/4K (16:9) 1:1 identical!
  const rawHalfW = halfH * uiCam.aspect;
  const halfW = Math.min(rawHalfW, halfH * 1.88);
  const portrait = isPortraitViewport();
  isPortrait = portrait;
  const vhPx = Math.max(1, window.innerHeight);

  // Exact aspect-safe lower editorial zone on phones & portrait tablets (strictly above 54px pill dock, below character face)
  const pillSafeWorld = (2 * halfH) * (92 / vhPx);
  const bottomSafeY = -halfH + pillSafeWorld;
  const topPanelLimitY = portrait
    ? uiCam.aspect > 0.62
      ? -halfH * 0.05 // iPad Mini / wide portrait
      : uiCam.aspect > 0.50
      ? -halfH * 0.02 // iPhone SE / shorter 16:9 phones
      : halfH * 0.02 // Tall modern phones (S20 Ultra, A51, iPhone 15)
    : -halfH * 0.11;
  const availPanelH = Math.max(0.55, topPanelLimitY - bottomSafeY);
  portraitPanelTopNorm = THREE.MathUtils.clamp(0.5 - topPanelLimitY / (2 * halfH) - 0.03, 0.42, 0.58);

  // Talent UI Layout (SOLO, DUO & AGENCY Layer 2)
  const row0Items = nameWords.filter((c) => c.row === 0);
  const row1Items = nameWords.filter((c) => c.row === 1);
  const maxIntroWidthUnits = Math.max(
    1.8,
    row0Items.reduce((acc, c) => acc + c.widthRatio * 0.62, 0),
    row1Items.reduce((acc, c) => acc + c.widthRatio * 0.62, 0)
  );
  const isDuoCenterIntro = activeMode === 'duo' || portrait;
  const introScale = portrait
    ? Math.min(halfH * 0.25, (halfW * 1.56) / maxIntroWidthUnits)
    : Math.min(
        halfH * (isDuoCenterIntro ? 0.50 : 0.56),
        halfW * (isDuoCenterIntro ? 0.30 : 0.34),
        (halfW * (isDuoCenterIntro ? 0.84 : 0.72)) / maxIntroWidthUnits
      );
  const introRightEdge = -halfW * 0.17;

  const computeRowX = (row: 0 | 1) => {
    const items = row === 0 ? row0Items : row1Items;
    const widths = items.map((c) => c.widthRatio * introScale * 0.62);
    const totalW = widths.reduce((a, b) => a + b, 0);
    let cursor = isDuoCenterIntro ? -totalW * 0.5 : introRightEdge - totalW;
    return items.map((_, i) => {
      const cx = cursor + widths[i] * 0.5;
      cursor += widths[i];
      return cx;
    });
  };
  const row0Xs = computeRowX(0);
  const row1Xs = computeRowX(1);

  morphGlyphs.forEach((mg) => {
    mg.introScale = introScale;
    const x = mg.row === 0 ? row0Xs[mg.colIdx] : row1Xs[mg.colIdx];
    const y = portrait
      ? (mg.row === 0 ? -halfH * 0.20 + introScale * 0.34 : -halfH * 0.20 - introScale * 0.44)
      : (mg.row === 0 ? introScale * 0.32 : -introScale * 0.46);
    mg.introPos.set(x, y, 0);
  });

  const labelScale = introScale * 0.44;
  introLabelMesh.scale.set(labelScale, labelScale, 1);
  if (isDuoCenterIntro) {
    introLabelMesh.position.set(0, (portrait ? -halfH * 0.20 : 0) + introScale * 0.92, 0);
  } else {
    introLabelMesh.position.set(introRightEdge - (1200 / 200) * labelScale * 0.5, introScale * 0.92, 0);
  }

  // Adaptive vertical hero name scaling — on portrait, stays strictly between the 2-row top HUD and the lower panel top!
  const safeTopY = portrait ? halfH * 0.66 : halfH * 0.68;
  const safeBotY = portrait ? Math.max(halfH * 0.14, topPanelLimitY + halfH * 0.16) : -halfH * 0.62;
  const safeSpanY = Math.max(0.28, safeTopY - safeBotY);
  const safeCenterY = (safeTopY + safeBotY) * 0.5;
  const col1X = portrait ? -halfW * (uiCam.aspect > 0.62 ? 0.80 : 0.84) : -halfW * 0.87;
  const col2X = portrait ? -halfW * (uiCam.aspect > 0.62 ? 0.66 : 0.68) : -halfW * 0.68;

  const layoutPairedColumns = (
    glyphs: MorphGlyph[],
    words: NameWordSpec[],
    applyImmediate: boolean,
    stepRatio = 0.64,
    maxCapH = 0.41
  ) => {
    const c0 = Math.max(1, words.filter((w) => w.row === 0).length);
    const c1 = Math.max(1, words.filter((w) => w.row === 1).length);
    const maxC = Math.max(c0, c1);
    const baseScale = Math.min(
      halfH * (portrait ? 0.175 : maxCapH),
      halfW * (portrait ? 0.26 : 0.22),
      safeSpanY / (stepRatio * maxC + 0.34)
    );

    let scale0 = baseScale;
    let scale1 = baseScale;
    if (c0 >= c1 * 1.45) {
      const targetScale = (safeSpanY * 0.84) / (stepRatio * c1 + 0.34);
      scale1 = Math.min(halfH * ((portrait ? 0.20 : maxCapH) + 0.05), halfW * (portrait ? 0.28 : 0.23), baseScale * 1.68, targetScale);
    } else if (c1 >= c0 * 1.45) {
      const targetScale = (safeSpanY * 0.84) / (stepRatio * c0 + 0.34);
      scale0 = Math.min(halfH * ((portrait ? 0.20 : maxCapH) + 0.05), halfW * (portrait ? 0.28 : 0.23), baseScale * 1.68, targetScale);
    }

    const step0 = scale0 * stepRatio;
    const step1 = scale1 * stepRatio;

    glyphs.forEach((mg) => {
      const isRow0 = mg.row === 0;
      const sc = isRow0 ? scale0 : scale1;
      const st = isRow0 ? step0 : step1;
      const count = isRow0 ? c0 : c1;
      mg.s0Scale = sc;
      const colTopY = safeCenterY + ((count - 1) * st) * 0.5;
      const staggerDown = !isRow0 && count < c0 && scale1 === baseScale ? st * 0.16 : 0;
      mg.s0Pos.set(isRow0 ? col1X : col2X, colTopY - staggerDown - mg.colIdx * st, 0);
      if (applyImmediate) {
        mg.mesh.position.copy(mg.s0Pos);
        mg.mesh.scale.set(sc, sc, 1);
      }
    });
  };

  layoutPairedColumns(morphGlyphs, nameWords, false, 0.64, 0.41);
  if (duoMemberGlyphs.length > 0) {
    layoutPairedColumns(duoMemberGlyphs, duoMemberWords, true, 0.64, 0.41);
  }
  if (jpGlyphs.length > 0) {
    layoutPairedColumns(jpGlyphs, jpWords, true, 0.72, 0.46);
  }

  if (portrait) {
    // Portrait aspect-calibrated editorial box: guaranteed strictly between topPanelLimitY and bottomSafeY on ALL phones & tablets
    const maxPortraitW = Math.min(halfW * 1.88, halfH * 1.16);
    // Stage 0 Profile: affil (180/1280) + meta content (~1120/1280) = 1.015 aspect ratio
    const pProfileW = Math.min(maxPortraitW, availPanelH / 0.96);
    const pAffilH = pProfileW * (180 / 1280);
    const pMetaH = pProfileW * (1260 / 1280);
    affilMesh.scale.set(pAffilH, pAffilH, 1);
    affilMesh.position.set(0, topPanelLimitY - pAffilH * 0.46, 0);
    s0MetaMesh.scale.set(pMetaH, pMetaH, 1);
    s0MetaMesh.position.set(0, affilMesh.position.y - pAffilH * 0.44 - pMetaH * 0.5, 0);

    // Stage 1 (FORM), Stage 2 (MEDIA), Stage 3 (LINKS): anchor top cleanly at topPanelLimitY
    const pStageW = Math.min(maxPortraitW, availPanelH / 0.94);
    const pStageCenterY = topPanelLimitY - pStageW * 0.5;
    laterStagePanels[0].mesh.scale.set(pStageW, pStageW, 1);
    laterStagePanels[0].mesh.position.set(0, -1 * SECTION_STEP_Y + pStageCenterY, 0);

    laterStagePanels[1].mesh.scale.set(pStageW, pStageW, 1);
    laterStagePanels[1].mesh.position.set(0, -2 * SECTION_STEP_Y + pStageCenterY, 0);

    laterStagePanels[2].mesh.scale.set(pStageW, pStageW, 1);
    laterStagePanels[2].mesh.position.set(0, -3 * SECTION_STEP_Y + pStageCenterY, 0);

    // Center 3D video slab strictly inside the reserved bottom open band of Stage 1 (predebut) & Stage 2 (media)
    videoRightX = 0;
    videoRightY = -1 * SECTION_STEP_Y + Math.max(bottomSafeY + 0.22, topPanelLimitY - pStageW * 0.62);
    videoLeftX = 0;
    videoLeftY = -2 * SECTION_STEP_Y + Math.max(bottomSafeY + 0.22, topPanelLimitY - pStageW * 0.72);

    // Agency Hub portrait stack (centered, full width, never colliding with top HUD or bottom pill)
    const hubTopSafe = halfH * 0.74;
    const hubAvailH = Math.max(0.8, hubTopSafe - bottomSafeY);
    const hubFullH = Math.min(hubAvailH * 0.88, (maxPortraitW) / (1680 / 1140));
    hubOverviewMesh.scale.set(hubFullH, hubFullH, 1);
    hubOverviewMesh.position.set(0, (hubTopSafe + bottomSafeY) * 0.5, 0);

    const overviewScaleY = hubFullH / 1140;
    const agIntroH = overviewScaleY * 620;
    const overviewTitleCenterY = hubOverviewMesh.position.y + hubFullH * (0.5 - 184 / 1140);
    agencyIntroSubMesh.scale.set(agIntroH, agIntroH, 1);
    agencyIntroSubMesh.position.set(0, 0, 0);
    agencyHeroTitleMesh.scale.set(agIntroH, agIntroH, 1);
    agencyHeroTitleMesh.position.set(0, overviewTitleCenterY, 0);
    for (const tr of agencyTitleTrails) {
      tr.mesh.scale.set(agIntroH, agIntroH, 1);
      tr.mesh.position.set(0, overviewTitleCenterY, 0);
    }

    const agInfoW = Math.min(maxPortraitW, availPanelH / (1180 / 1280));
    const agInfoH = agInfoW * (1180 / 1280);
    hubTalentsInfoMesh.scale.set(agInfoH, agInfoH, 1);
    hubTalentsInfoMesh.position.set(0, -1 * SECTION_STEP_Y + topPanelLimitY - agInfoH * 0.5, 0);

    const hubBroadcastSide = Math.min(maxPortraitW, hubAvailH * 0.44);
    hubBroadcastMesh.scale.set(hubBroadcastSide, hubBroadcastSide, 1);
    hubBroadcastMesh.position.set(0, -2 * SECTION_STEP_Y + hubTopSafe - hubBroadcastSide * 0.52, 0);

    hubVideoX = 0;
    hubVideoY = -2 * SECTION_STEP_Y - halfH * 0.14;

    const brRightW = Math.min(maxPortraitW, hubAvailH * 0.58);
    const brRightH = brRightW * (620 / 1280);
    hubBroadcastRightMesh.scale.set(brRightH, brRightH, 1);
    hubBroadcastRightMesh.position.set(0, -2 * SECTION_STEP_Y + bottomSafeY + brRightH * 0.54, 0);

    const hubOffH = Math.min(hubAvailH * 0.88, maxPortraitW / (1680 / 1140));
    hubOfficialMesh.scale.set(hubOffH, hubOffH, 1);
    hubOfficialMesh.position.set(0, -3 * SECTION_STEP_Y + (hubTopSafe + bottomSafeY) * 0.5, 0);
    return;
  }

  const availMetaW = halfW * 0.68;
  const metaW = Math.min(availMetaW, halfH * 1.58 * (1280 / 1260));
  const metaH = metaW * (1260 / 1280);
  const metaLeftX = -halfW * 0.56;
  s0MetaMesh.scale.set(metaH, metaH, 1);
  s0MetaMesh.position.set(metaLeftX + metaW * 0.5, -halfH * 0.11, 0);

  const affilH = metaW * (180 / 1280);
  affilMesh.scale.set(affilH, affilH, 1);
  affilMesh.position.set(metaLeftX + metaW * 0.5, s0MetaMesh.position.y + metaH * 0.5 + affilH * 0.46, 0);

  const sideW = Math.min(halfW * 0.84, halfH * 1.56);
  const formSideW = Math.min(halfW * 0.86, halfH * 1.66);
  const formRightX = halfW * 0.135 + formSideW * 0.5;
  const rightX = halfW * 0.05 + sideW * 0.5;
  const leftX = -halfW * 0.10 - sideW * 0.5;

  laterStagePanels[0].mesh.scale.set(formSideW, formSideW, 1);
  laterStagePanels[0].mesh.position.set(formRightX, -1 * SECTION_STEP_Y, 0);

  laterStagePanels[1].mesh.scale.set(sideW, sideW, 1);
  laterStagePanels[1].mesh.position.set(leftX, -2 * SECTION_STEP_Y + 0.14, 0);

  laterStagePanels[2].mesh.scale.set(sideW, sideW, 1);
  laterStagePanels[2].mesh.position.set(rightX, -3 * SECTION_STEP_Y, 0);

  const videoHalfW = 0.47;
  const s1TextLeft = formRightX - formSideW * 0.5 + (60 / 1280) * formSideW;
  videoRightX = s1TextLeft + videoHalfW;
  videoRightY = -1 * SECTION_STEP_Y + formSideW * (0.5 - 760 / 1280);

  const s2TextRight = leftX + sideW * (1200 / 1280 - 0.5);
  videoLeftX = s2TextRight - videoHalfW;
  videoLeftY = -2 * SECTION_STEP_Y + 0.14 + sideW * (0.5 - 975 / 1280);

  // Agency Layer 1 Company Hub Layout
  const hubFullH = Math.min(halfH * 1.54, (halfW * 1.72) / (1680 / 1140));
  hubOverviewMesh.scale.set(hubFullH, hubFullH, 1);
  hubOverviewMesh.position.set(0, -halfH * 0.04, 0);

  // Match sole Agency Title scale & Y 1:1 with the reserved header slot inside hubOverviewMesh
  const overviewScaleY = hubFullH / 1140;
  const agIntroH = overviewScaleY * 620;
  const overviewTitleCenterY = hubOverviewMesh.position.y + hubFullH * (0.5 - 184 / 1140);
  agencyIntroSubMesh.scale.set(agIntroH, agIntroH, 1);
  agencyIntroSubMesh.position.set(0, 0, 0);
  agencyHeroTitleMesh.scale.set(agIntroH, agIntroH, 1);
  agencyHeroTitleMesh.position.set(0, overviewTitleCenterY, 0);
  for (const tr of agencyTitleTrails) {
    tr.mesh.scale.set(agIntroH, agIntroH, 1);
    tr.mesh.position.set(0, overviewTitleCenterY, 0);
  }

  // Larger, commanding live talent panel aligned directly beneath #agency-roster-bar (left: 72px)
  const agInfoW = Math.min(halfW * 1.06, halfH * 1.44 * (1280 / 1180));
  const agInfoH = agInfoW * (1180 / 1280);
  const agLeftMarginX = -halfW + (72 / Math.max(1, window.innerWidth)) * (halfW * 2) - (40 / 1280) * agInfoW;
  hubTalentsInfoMesh.scale.set(agInfoH, agInfoH, 1);
  hubTalentsInfoMesh.position.set(agLeftMarginX + agInfoW * 0.5, -1 * SECTION_STEP_Y - halfH * 0.25, 0);

  const hubBroadcastSide = Math.min(halfW * 0.88, halfH * 1.54);
  hubBroadcastMesh.scale.set(hubBroadcastSide, hubBroadcastSide, 1);
  hubBroadcastMesh.position.set(-halfW * 0.06 - hubBroadcastSide * 0.5, -2 * SECTION_STEP_Y, 0);

  // Balanced right column on BROADCAST: 3D Showreel Monitor top-right + Live Agency Schedule directly underneath
  hubVideoX = halfW * 0.47;
  hubVideoY = -2 * SECTION_STEP_Y + halfH * 0.28;

  const brRightW = Math.min(halfW * 0.82, halfH * 1.44);
  const brRightH = brRightW * (620 / 1280);
  hubBroadcastRightMesh.scale.set(brRightH, brRightH, 1);
  hubBroadcastRightMesh.position.set(hubVideoX, -2 * SECTION_STEP_Y - halfH * 0.42, 0);

  const hubOffH = Math.min(halfH * 1.54, (halfW * 1.72) / (1680 / 1140));
  hubOfficialMesh.scale.set(hubOffH, hubOffH, 1);
  hubOfficialMesh.position.set(0, -3 * SECTION_STEP_Y - halfH * 0.04, 0);
}
layoutMargins();

// ============================================================================
// 5. VOICE SAMPLE CUE AUDIO & ANIMATED VIDEO PLAYER MODAL
// ============================================================================
let audioCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let activeAudioEl: HTMLAudioElement | null = null;
let cueTimer = 0;
let freqBins = new Uint8Array(128);

function stopVoiceCue(): void {
  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl = null;
  }
  activeCueId = '';
  cueTimer = 0;
}

function triggerVoiceCue(id: string, audioUrl?: string): void {
  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl = null;
  }

  if (activeCueId === id) {
    activeCueId = '';
    cueTimer = 0;
    s2PanelLayer.redraw();
    return;
  }

  activeCueId = id;
  s2PanelLayer.redraw();

  if (audioUrl) {
    audioCtx = audioCtx || new AudioContext();
    void audioCtx.resume();
    const el = new Audio(audioUrl);
    el.crossOrigin = 'anonymous';
    const src = audioCtx.createMediaElementSource(el);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    analyser.connect(audioCtx.destination);
    freqBins = new Uint8Array(analyser.frequencyBinCount);
    el.onended = () => {
      activeCueId = '';
      activeAudioEl = null;
      s2PanelLayer.redraw();
      if (isPortrait) renderMobileDeck();
    };
    activeAudioEl = el;
    void el.play();
  } else {
    cueTimer = 2.6;
  }
}

const videoModal = document.getElementById('video-modal')!;
const videoFrame = document.getElementById('video-frame')!;
const videoTitleEl = document.getElementById('video-title')!;
let modalCloseTimer: number | null = null;

function openVideoPlayer(): void {
  if (modalCloseTimer !== null) {
    window.clearTimeout(modalCloseTimer);
    modalCloseTimer = null;
  }
  const mediaCfg = getActiveMediaConfig();
  const modalTitle =
    activePhase === 'predebut'
      ? mediaCfg.videoTitle
      : (mediaCfg.liveVideoTitle ?? mediaCfg.videoTitle);
  videoTitleEl.textContent = modalTitle;
  videoFrame.innerHTML = '';

  if (mediaCfg.youtubeId) {
    const iframe = document.createElement('iframe');
    iframe.src = `https://www.youtube.com/embed/${mediaCfg.youtubeId}?autoplay=1`;
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.allowFullscreen = true;
    videoFrame.appendChild(iframe);
  } else if (mediaCfg.videoUrl) {
    const vid = document.createElement('video');
    vid.src = mediaCfg.videoUrl;
    vid.crossOrigin = 'anonymous';
    vid.controls = true;
    vid.autoplay = true;
    vid.playsInline = true;
    try {
      audioCtx = audioCtx || new AudioContext();
      void audioCtx.resume();
      const src = audioCtx.createMediaElementSource(vid);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
      freqBins = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      // Fallback if browser restricts audio routing
    }
    videoFrame.appendChild(vid);
  } else {
    const msg = document.createElement('div');
    msg.className = 'video-placeholder';
    const titleSpan = document.createElement('div');
    titleSpan.className = 'video-placeholder-title';
    titleSpan.textContent = modalTitle;
    const subSpan = document.createElement('div');
    subSpan.className = 'video-placeholder-sub';
    subSpan.textContent = 'COMING SOON';
    msg.appendChild(titleSpan);
    msg.appendChild(subSpan);
    videoFrame.appendChild(msg);
  }
  videoModal.hidden = false;
  requestAnimationFrame(() => {
    videoModal.classList.add('is-open');
  });
}

function closeVideoPlayer(): void {
  videoModal.classList.remove('is-open');
  modalCloseTimer = window.setTimeout(() => {
    videoModal.hidden = true;
    videoFrame.innerHTML = '';
    modalCloseTimer = null;
  }, 340);
}

document.getElementById('video-close')?.addEventListener('click', closeVideoPlayer);
videoModal.addEventListener('click', (e) => {
  if (e.target === videoModal) closeVideoPlayer();
});

// ============================================================================
// 5B. DEDICATED PHONE-ONLY EDITORIAL STAGE DECK (Desktop/Landscape 100% Untouched)
// ============================================================================
const mobileStageDeck = document.createElement('section');
mobileStageDeck.id = 'mobile-stage-deck';
document.body.appendChild(mobileStageDeck);

// Collapsible Left-Edge Phone Agency Talent Slider Drawer (Desktop untouched)
const mobileTalentDrawer = document.createElement('aside');
mobileTalentDrawer.id = 'mobile-talent-drawer';
mobileTalentDrawer.innerHTML = `
  <div class="mtd-rail" data-mtd-rail></div>
  <button type="button" class="mtd-tab" data-mtd-toggle aria-label="Toggle Talents Roster">
    <span class="mtd-tab-label">TALENTS</span>
    <svg class="mtd-tab-chevron" viewBox="0 0 12 12"><polyline points="4,2 8,6 4,10"></polyline></svg>
  </button>
`;
document.body.appendChild(mobileTalentDrawer);
const mobileTalentRail = mobileTalentDrawer.querySelector('[data-mtd-rail]') as HTMLElement;
const mobileTalentTabBtn = mobileTalentDrawer.querySelector('[data-mtd-toggle]') as HTMLButtonElement;
let mobileTalentDrawerOpen = false;

function setMobileTalentDrawerOpen(open: boolean): void {
  mobileTalentDrawerOpen = open;
  mobileTalentDrawer.classList.toggle('is-open', open);
}

mobileTalentTabBtn.addEventListener('click', (ev) => {
  ev.stopPropagation();
  setMobileTalentDrawerOpen(!mobileTalentDrawerOpen);
});

document.addEventListener('click', (ev) => {
  if (!mobileTalentDrawerOpen) return;
  const tgt = ev.target as HTMLElement | null;
  if (tgt && !tgt.closest('#mobile-talent-drawer')) {
    setMobileTalentDrawerOpen(false);
  }
});

function renderMobileTalentDrawer(): void {
  const isSealedPhase = activePhase === 'predebut';
  mobileTalentDrawer.classList.toggle('is-predebut', isSealedPhase);
  mobileTalentRail.innerHTML = '';
  resolvedTalents.forEach((tal, idx) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `mtd-item${idx === activeTalentIdx ? ' is-active' : ''}`;
    item.dataset.mtdIdx = String(idx);
    // In Pre-Debut, omit the <img> completely so zero face pixels can ever bleed through on high-brightness OLED screens!
    const thumbInner = isSealedPhase
      ? `<span class="mtd-seal-emblem" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><circle cx="12" cy="16" r="1.2" fill="currentColor" stroke="none"/></svg></span>`
      : tal.iconUrl
        ? `<img src="${escMobileHtml(encodeAssetPath(tal.iconUrl))}" alt="${escMobileHtml(tal.firstName)}" loading="lazy" decoding="async" />`
        : `<span class="mtd-kanji">${escMobileHtml(tal.nativeFirst || tal.firstName.slice(0, 1))}</span>`;
    const labelText = isSealedPhase ? 'SEALED' : tal.firstName;
    item.innerHTML = `<div class="mtd-thumb">${thumbInner}</div><span class="mtd-name">${escMobileHtml(labelText)}</span>`;
    item.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setMobileTalentDrawerOpen(false);
      void switchAgencyHubTalent(idx);
    });
    mobileTalentRail.appendChild(item);
  });
}

function syncMobileTalentDrawerActive(): void {
  const wasPredebut = mobileTalentDrawer.classList.contains('is-predebut');
  const isPredebutNow = activePhase === 'predebut';
  const items = mobileTalentRail.querySelectorAll<HTMLButtonElement>('.mtd-item');
  if (items.length !== resolvedTalents.length || wasPredebut !== isPredebutNow) {
    renderMobileTalentDrawer();
    return;
  }
  items.forEach((btn) => {
    btn.classList.toggle('is-active', Number(btn.dataset.mtdIdx) === activeTalentIdx);
  });
}

let mobileExpCatFilter = 'ALL';

function escMobileHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatLeadShaderName(raw: string): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  return `<span class="m-lead">${escMobileHtml(clean.slice(0, 1))}</span>${escMobileHtml(clean.slice(1))}`;
}

function makeBrandSvg(id: string): string {
  const pathStr = OFFICIAL_BRAND_PATHS[id.toLowerCase()] ?? OFFICIAL_BRAND_PATHS.booth;
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${pathStr}"/></svg>`;
}

function buildInlineMobileVideoHtml(title: string): string {
  return `
    <div class="m-video-stage" data-m-vstage>
      <button type="button" class="m-video-cover" data-m-act="play-inline-video">
        <span class="m-play-glyph"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
        <span class="m-video-lbl">${escMobileHtml(title)}</span>
      </button>
    </div>
  `;
}

function bindInlineMobileVideo(container: HTMLElement, title: string): void {
  const stage = container.querySelector('[data-m-vstage]') as HTMLElement | null;
  if (!stage) return;
  const resetCover = () => {
    stage.innerHTML = `
      <button type="button" class="m-video-cover" data-m-act="play-inline-video">
        <span class="m-play-glyph"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
        <span class="m-video-lbl">${escMobileHtml(title)}</span>
      </button>
    `;
    attachPlay();
  };
  const attachPlay = () => {
    stage.querySelector('[data-m-act="play-inline-video"]')?.addEventListener('click', () => {
      const mediaCfg = getActiveMediaConfig();
      stage.innerHTML = '';
      if (mediaCfg.youtubeId) {
        const iframe = document.createElement('iframe');
        iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(mediaCfg.youtubeId)}?autoplay=1&playsinline=1&rel=0`;
        iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
        iframe.allowFullscreen = true;
        stage.appendChild(iframe);
      } else if (mediaCfg.videoUrl) {
        const vid = document.createElement('video');
        vid.src = mediaCfg.videoUrl;
        vid.crossOrigin = 'anonymous';
        vid.controls = true;
        vid.autoplay = true;
        vid.playsInline = true;
        try {
          audioCtx = audioCtx || new AudioContext();
          void audioCtx.resume();
          const src = audioCtx.createMediaElementSource(vid);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          analyser.connect(audioCtx.destination);
          freqBins = new Uint8Array(analyser.frequencyBinCount);
        } catch {
          // AudioContext routing optional on mobile
        }
        stage.appendChild(vid);
      } else {
        const soon = document.createElement('div');
        soon.className = 'm-video-cover';
        soon.style.cursor = 'default';
        soon.innerHTML = `
          <span class="m-video-lbl">${escMobileHtml(title)}</span>
          <span class="m-video-sub">COMING SOON</span>
        `;
        stage.appendChild(soon);
      }
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'm-video-stop';
      stopBtn.setAttribute('aria-label', 'Close video');
      stopBtn.textContent = '×';
      stopBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        resetCover();
      });
      stage.appendChild(stopBtn);
    });
  };
  attachPlay();
}

function renderMobileDeck(): void {
  if (!isPortraitViewport()) {
    mobileStageDeck.classList.remove('is-visible');
    return;
  }

  const prevScrollEl = mobileStageDeck.querySelector('.m-scroll') as HTMLElement | null;
  const keepScrollTop = prevScrollEl?.dataset.stageKey === `${activeMode}:${agencyLayer}:${targetStage}:${profileSubTab}:${mobileExpCatFilter}`
    ? prevScrollEl.scrollTop
    : 0;
  const stageKey = `${activeMode}:${agencyLayer}:${targetStage}:${profileSubTab}:${mobileExpCatFilter}`;

  const onTalentForm = !isHubView() && targetStage === 1 && activePhase === 'live';
  const onHubFullStage = isHubView() && targetStage !== 1;
  mobileStageDeck.classList.toggle('is-compact-form', onTalentForm);
  mobileStageDeck.classList.toggle('is-compact-deck', SITE_CONFIG.mobile?.deckSize === 'compact');
  mobileStageDeck.classList.toggle('is-hub-full', onHubFullStage);

  const showTalentDrawer = isHubView() && targetStage === 1;
  if (showTalentDrawer) {
    syncMobileTalentDrawerActive();
  } else if (mobileTalentDrawerOpen) {
    setMobileTalentDrawerOpen(false);
  }
  mobileTalentDrawer.classList.toggle('is-available', showTalentDrawer);

  // AGENCY HUB MOBILE VIEWS
  if (isHubView()) {
    if (targetStage === 0) {
      const rawAgencyName = (SITE_CONFIG.agency.name || 'OFFICIAL AGENCY').trim();
      const nameParts = rawAgencyName.split(/\s+/).filter(Boolean);
      const primaryWord = nameParts[0] || rawAgencyName;
      const secondaryWords = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';
      const overviewHeading = (SITE_CONFIG.agency.overviewHeading || `ABOUT ${rawAgencyName}`).trim();
      const pillarsHtml = (SITE_CONFIG.agency.pillars ?? [])
        .map(
          (pl) => `
          <div class="m-pillar-row">
            <span class="m-pillar-lbl">${escMobileHtml(pl.label)}</span>
            <span class="m-pillar-val">${escMobileHtml(pl.value)}</span>
          </div>`
        )
        .join('');
      const specsHtml = (SITE_CONFIG.agency.overviewSpecs ?? [])
        .map(
          (sp) => `
          <div class="m-spec-cell">
            <span class="m-spec-lbl">${escMobileHtml(sp.label)}</span>
            <span class="m-spec-val ${sp.featured ? 'is-featured' : ''}">${escMobileHtml(sp.label === 'TALENTS' ? `${resolvedTalents.length} ACTIVE` : sp.value)}</span>
          </div>`
        )
        .join('');
      mobileStageDeck.innerHTML = `
        <div class="m-agency-masthead">
          <div class="m-kicker">${escMobileHtml(SITE_CONFIG.agency.introSubtitle || 'OFFICIAL VTUBER AGENCY')}</div>
          <div class="m-agency-25d">
            <div class="m-agency-slab">
              <span class="m-agency-depth" aria-hidden="true">${escMobileHtml(primaryWord)}</span>
              <span class="m-agency-face">${escMobileHtml(primaryWord)}</span>
            </div>
          </div>
          ${secondaryWords ? `<div class="m-agency-subword">${escMobileHtml(secondaryWords)}</div>` : ''}
          ${SITE_CONFIG.agency.unit ? `<div class="m-agency-unit">${escMobileHtml(SITE_CONFIG.agency.unit)}</div>` : ''}
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          ${overviewHeading ? `<div class="m-section-head"><span>${escMobileHtml(overviewHeading)}</span></div>` : ''}
          <div class="m-lore">${escMobileHtml((SITE_CONFIG.agency.introSummary || []).join(' '))}</div>
          ${pillarsHtml ? `<div class="m-pillar-list">${pillarsHtml}</div>` : ''}
          <div class="m-spec-grid">${specsHtml}</div>
        </div>
      `;
    } else if (targetStage === 1) {
      const tal = activeTalent;
      const specsHtml = (tal.specs ?? [])
        .slice(0, 6)
        .map((sp) => {
          const locked = activePhase === 'predebut' && sp.revealPhase === 'live';
          return `
            <div class="m-spec-cell">
              <span class="m-spec-lbl">${escMobileHtml(sp.label)}</span>
              <span class="m-spec-val ${locked ? 'is-sealed' : sp.featured ? 'is-featured' : ''}">${escMobileHtml(locked ? 'SEALED UNTIL DEBUT' : sp.value)}</span>
            </div>`;
        })
        .join('');
      mobileStageDeck.innerHTML = `
        <div class="m-head">
          <div class="m-kicker">${escMobileHtml(tal.unitTitle || 'OFFICIAL TALENT')}</div>
          <div class="m-title-row">
            <span class="m-title">${escMobileHtml(`${tal.firstName} ${tal.lastName}`.trim())}</span>
            <span class="m-native">${escMobileHtml(`${tal.nativeFirst || ''}${tal.nativeLast || ''}`)}</span>
          </div>
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          <div class="m-lore">${escMobileHtml(tal.shortBio || tal.bio?.[0] || '')}</div>
          <div class="m-spec-grid">${specsHtml}</div>
          <button type="button" class="m-cta-btn" data-m-act="enter-talent">OPEN FULL PROFILE</button>
        </div>
      `;
      mobileStageDeck.querySelector('[data-m-act="enter-talent"]')?.addEventListener('click', () => {
        void enterAgencyTalent(activeTalentIdx);
      });
    } else if (targetStage === 2) {
      const mediaCfg = getActiveMediaConfig();
      const videoTitle = activePhase === 'predebut' ? mediaCfg.videoTitle : (mediaCfg.liveVideoTitle ?? mediaCfg.videoTitle);
      const cats = getBroadcastCategories();
      if (!cats.includes(broadcastCategoryFilter)) broadcastCategoryFilter = 'ALL';
      const newsItems = (SITE_CONFIG.agency.news ?? []).filter((n) => {
        if (broadcastCategoryFilter === 'ALL') return true;
        return String(n.category || '').trim().toUpperCase() === broadcastCategoryFilter;
      });
      const newsHtml = newsItems
        .slice(0, 6)
        .map(
          (n) => `
          <div class="m-note-item">
            <div class="m-spec-lbl">${escMobileHtml(`${n.date}  ·  ${n.category}`)}</div>
            <div class="m-note-body">${escMobileHtml(n.headline)}</div>
          </div>`
        )
        .join('');
      const agScheduleRows = getAgencyWeeklySchedule();
      const agSchedHtml = agScheduleRows.length
        ? `
          <div class="m-section-head">
            <span>WEEKLY STREAM SCHEDULE</span>
            <span class="m-section-sub">${escMobileHtml(getLocalTzLabel())}</span>
          </div>
          <div class="m-sched-list">
            ${agScheduleRows
              .map(
                (row) => `
              <div class="m-sched-row">
                <span class="m-sched-day">${escMobileHtml(row.day)}</span>
                <span class="m-sched-time">${escMobileHtml(formatLocalScheduleTime(row.utcHour, row.utcMinute))}</span>
                <span class="m-sched-show">${escMobileHtml(`${row.talent} · ${row.show}`)}</span>
              </div>`
              )
              .join('')}
          </div>`
        : '';
      const audUrl = SITE_CONFIG.agency.auditionUrl?.trim();
      const audRoles = SITE_CONFIG.agency.auditionRoles?.trim();
      const audCtaHtml = audUrl
        ? `<a class="m-cta-btn" href="${escMobileHtml(audUrl)}" target="_blank" rel="noopener noreferrer" style="margin-top:10px;">${escMobileHtml((SITE_CONFIG.agency.auditionCtaLabel || 'SUBMIT APPLICATION').toUpperCase())}</a>`
        : '';
      mobileStageDeck.innerHTML = `
        <div class="m-head">
          <div class="m-kicker">ANNOUNCEMENTS AND AUDITIONS</div>
          <div class="m-title-row"><span class="m-title">BROADCAST</span></div>
          <div class="m-cat-bar">
            ${cats
              .map(
                (c) => `<button type="button" class="m-cat-btn ${broadcastCategoryFilter === c ? 'is-active' : ''}" data-m-bcat="${c}">${c}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          ${buildInlineMobileVideoHtml(videoTitle || 'OFFICIAL PV')}
          <div class="m-note-list">${newsHtml}</div>
          ${agSchedHtml}
          ${
            SITE_CONFIG.agency.auditionTitle
              ? `<div class="m-note-item" style="margin-top:10px;">
                   <div class="m-spec-lbl">${escMobileHtml(SITE_CONFIG.agency.auditionTitle)}</div>
                   <div class="m-note-body">${escMobileHtml(SITE_CONFIG.agency.auditionBody || '')}</div>
                   ${audRoles ? `<div class="m-roles-line">${escMobileHtml(audRoles)}</div>` : ''}
                   ${audCtaHtml}
                 </div>`
              : ''
          }
        </div>
      `;
      bindInlineMobileVideo(mobileStageDeck, videoTitle || 'OFFICIAL PV');
      mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-bcat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          broadcastCategoryFilter = btn.dataset.mBcat || 'ALL';
          hubBroadcastLayer.redraw();
          renderMobileDeck();
        });
      });
    } else {
      const inquiriesHtml = (SITE_CONFIG.agency.inquiries ?? [])
        .map((iq) => {
          const targetUrl = (iq.url || (iq.contact && iq.contact.includes('@') ? `mailto:${iq.contact}` : '')).trim();
          const contactHtml = iq.contact
            ? targetUrl
              ? `<a href="${escMobileHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" style="color:#e0484c;font-weight:700;text-decoration:none;display:inline-block;margin-top:4px;">${escMobileHtml(iq.contact)}</a>`
              : `<div style="color:#e0484c;font-weight:700;margin-top:4px;">${escMobileHtml(iq.contact)}</div>`
            : '';
          return `
            <div class="m-note-item">
              <div class="m-spec-lbl">${escMobileHtml(iq.title)}</div>
              <div class="m-note-body">${escMobileHtml(iq.body)}</div>
              ${contactHtml}
            </div>`;
        })
        .join('');
      const linksHtml = (SITE_CONFIG.agency.officialLinks ?? [])
        .map(
          (lnk) => `
          <a class="m-link-card" href="${escMobileHtml(lnk.url)}" target="_blank" rel="noopener noreferrer">
            ${makeBrandSvg(lnk.id)}
            <span>${escMobileHtml(lnk.label)}</span>
          </a>`
        )
        .join('');
      mobileStageDeck.innerHTML = `
        <div class="m-head">
          <div class="m-kicker">${escMobileHtml(SITE_CONFIG.agency.name)}</div>
          <div class="m-title-row"><span class="m-title">OFFICIAL</span></div>
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          ${inquiriesHtml ? `<div class="m-note-list" style="margin-bottom:14px;">${inquiriesHtml}</div>` : ''}
          <div class="m-links-grid">${linksHtml}</div>
        </div>
      `;
    }
  } else if (targetStage === 0) {
    // TALENT STAGE 0: PROFILE (Horizontal Name + Affiliation + Identity / Tags & Notes all unified!)
    const isDuoShared = activeMode === 'duo' && duoProfileView === 'shared';
    const curP = activeMode === 'duo' ? getActiveDuoPartner() : activeTalent;
    const displayName = isDuoShared
      ? `${SITE_CONFIG.duo.unitFirst} ${SITE_CONFIG.duo.unitLast}`.trim()
      : `${curP.firstName} ${curP.lastName}`.trim();
    const displayNative = isDuoShared
      ? `${SITE_CONFIG.duo.nativeFirst || ''}${SITE_CONFIG.duo.nativeLast || ''}`
      : `${curP.nativeFirst || ''}${curP.nativeLast || ''}`;
    const kickerText = isDuoShared
      ? SITE_CONFIG.duo.unitTitle || 'OFFICIAL DUO'
      : activeMode === 'agency'
      ? curP.unitTitle || SITE_CONFIG.agency.name
      : activePhase === 'predebut'
      ? SITE_CONFIG.talent.affiliation.predebutTitle
      : SITE_CONFIG.talent.affiliation.independentTitle;

    const sourceBio = isDuoShared ? SITE_CONFIG.duo.bio : curP.bio;
    const sourceSpecs = isDuoShared ? SITE_CONFIG.duo.specs : curP.specs;
    const sourceTraits = isDuoShared ? SITE_CONFIG.duo.traits : curP.traits;
    const sourceTags = isDuoShared ? SITE_CONFIG.duo.hashtags : curP.hashtags;

    const duoToggleHtml =
      activeMode === 'duo'
        ? `<button type="button" class="m-subtab ${duoProfileView === 'shared' ? 'is-active' : ''}" data-m-duo="shared">UNIT</button>
           <button type="button" class="m-subtab ${duoProfileView === 'member' ? 'is-active' : ''}" data-m-duo="member">${escMobileHtml(curP.firstName)}</button>`
        : '';

    let bodyHtml = '';
    if (profileSubTab === 'identity') {
      const specsHtml = (sourceSpecs ?? [])
        .map((sp) => {
          const locked = activePhase === 'predebut' && sp.revealPhase === 'live';
          return `
            <div class="m-spec-cell">
              <span class="m-spec-lbl">${escMobileHtml(sp.label)}</span>
              <span class="m-spec-val ${locked ? 'is-sealed' : sp.featured ? 'is-featured' : ''}">${escMobileHtml(locked ? 'SEALED UNTIL DEBUT' : sp.value)}</span>
            </div>`;
        })
        .join('');
      bodyHtml = `
        ${sourceBio?.length ? `<div class="m-lore">${escMobileHtml(sourceBio.join(' '))}</div>` : ''}
        <div class="m-spec-grid">${specsHtml}</div>
      `;
    } else {
      const traitsHtml = (sourceTraits ?? [])
        .map((tr) => {
          const locked = activePhase === 'predebut' && tr.revealPhase === 'live';
          return `
            <div class="m-note-item">
              <div class="m-spec-lbl">${escMobileHtml(tr.label)}</div>
              <div class="m-note-body" style="${locked ? 'color:rgba(208,72,76,0.92);font-weight:700;' : ''}">${escMobileHtml(locked ? 'SEALED UNTIL DEBUT' : tr.value)}</div>
            </div>`;
        })
        .join('');
      const tagsHtml = (sourceTags ?? [])
        .map(
          (ht) => `
          <div class="m-spec-cell">
            <span class="m-spec-lbl">${escMobileHtml(ht.label)}</span>
            <span class="m-spec-val is-featured">${escMobileHtml(ht.tag)}</span>
          </div>`
        )
        .join('');
      const normKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '');
      const identitySpecLabels = new Set((sourceSpecs ?? []).map((sp) => normKey(sp.label)));
      const identityHasDesign = (sourceSpecs ?? []).some((sp) => /DESIGN|ILLUST|ART|MAMA/i.test(sp.label));
      const identityHasRig = (sourceSpecs ?? []).some((sp) => /RIG|LIVE2D|PAPA/i.test(sp.label));
      const uniqueExtraCredits =
        !isDuoShared && Array.isArray(curP.credits)
          ? curP.credits.filter((cr) => {
              const role = String(cr.role || '').trim();
              if (!role) return false;
              if (identitySpecLabels.has(normKey(role))) return false;
              if (identityHasDesign && /DESIGN|ILLUST|ART|MAMA/i.test(role)) return false;
              if (identityHasRig && /RIG|LIVE2D|PAPA/i.test(role)) return false;
              return true;
            })
          : [];
      const creditsHtml =
        uniqueExtraCredits.length > 0
          ? `<div class="m-section-head"><span>EXTRA CREDITS</span></div>
             <div class="m-spec-grid">${uniqueExtraCredits
               .map(
                 (cr) => `
                 <div class="m-spec-cell">
                   <span class="m-spec-lbl">${escMobileHtml(cr.role)}</span>
                   <span class="m-spec-val">${escMobileHtml(cr.creator)}</span>
                 </div>`
               )
               .join('')}</div>`
          : '';
      bodyHtml = `
        <div class="m-note-list">${traitsHtml}</div>
        <div class="m-spec-grid">${tagsHtml}</div>
        ${creditsHtml}
      `;
    }

    mobileStageDeck.innerHTML = `
      <div class="m-head">
        <div class="m-kicker">${escMobileHtml(kickerText)}</div>
        <div class="m-title-row">
          <span class="m-title">${formatLeadShaderName(displayName)}</span>
          ${displayNative ? `<span class="m-native">${escMobileHtml(displayNative)}</span>` : ''}
        </div>
        <div class="m-subtabs">
          ${duoToggleHtml}
          <button type="button" class="m-subtab ${profileSubTab === 'identity' ? 'is-active' : ''}" data-m-ptab="identity">IDENTITY</button>
          <button type="button" class="m-subtab ${profileSubTab === 'notes' ? 'is-active' : ''}" data-m-ptab="notes">TAGS &amp; NOTES</button>
        </div>
      </div>
      <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">${bodyHtml}</div>
    `;

    mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-ptab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        profileSubTab = btn.dataset.mPtab === 'notes' ? 'notes' : 'identity';
        renderMobileDeck();
      });
    });
    mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-duo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        duoProfileView = btn.dataset.mDuo === 'member' ? 'member' : 'shared';
        profileSubTab = 'identity';
        syncStageZeroAccent();
        renderMobileDeck();
      });
    });
  } else if (targetStage === 1) {
    // TALENT STAGE 1: FORM (Finger-friendly bounded expression shader buttons, instant toggle, zero flying particles)
    if (activePhase === 'predebut') {
      const mediaCfg = getActiveMediaConfig();
      const preLine = activeMode === 'duo' ? SITE_CONFIG.duo.predebutLine : activeTalent.predebutLine;
      mobileStageDeck.innerHTML = `
        <div class="m-head">
          <div class="m-kicker">PRE-DEBUT TEASER</div>
          <div class="m-title-row"><span class="m-title">COUNTDOWN</span></div>
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          <div class="m-countdown" id="m-live-countdown">${escMobileHtml(getCountdownString())}</div>
          <div class="m-lore">${escMobileHtml(preLine || 'SEALED UNTIL DEBUT')}</div>
          ${buildInlineMobileVideoHtml(mediaCfg.videoTitle || 'DEBUT TEASER')}
        </div>
      `;
      bindInlineMobileVideo(mobileStageDeck, mediaCfg.videoTitle || 'DEBUT TEASER');
    } else {
      const formSlot = getActiveFormSlot();
      const groups = categorizeExpressions(formSlot.resolvedExpressions);
      const validCats = ['ALL', ...groups.map((g) => g.title)];
      if (!validCats.includes(mobileExpCatFilter)) mobileExpCatFilter = 'ALL';

      const visibleItems =
        mobileExpCatFilter === 'ALL'
          ? groups.flatMap((g) => g.items)
          : groups.find((g) => g.title === mobileExpCatFilter)?.items ?? [];

      const expKicker =
        activeMode === 'duo'
          ? `${getActiveDuoPartner().firstName} · EXPRESSIONS`
          : 'EXPRESSIONS';

      const buttonsHtml = visibleItems
        .map((item) => {
          const isAct = formSlot.activeExpSet.has(item.id);
          return `<button type="button" class="m-exp-btn ${isAct ? 'is-active' : ''}" data-m-exp="${escMobileHtml(item.id)}">${escMobileHtml(item.label)}</button>`;
        })
        .join('');

      mobileStageDeck.innerHTML = `
        <div class="m-head">
          <div class="m-kicker">${escMobileHtml(expKicker)}</div>
          <div class="m-title-row"><span class="m-title">FORM</span></div>
          ${
            validCats.length > 2
              ? `<div class="m-cat-bar">${validCats
                  .map(
                    (c) => `<button type="button" class="m-cat-btn ${mobileExpCatFilter === c ? 'is-active' : ''}" data-m-ecat="${escMobileHtml(c)}">${escMobileHtml(c)}</button>`
                  )
                  .join('')}</div>`
              : ''
          }
        </div>
        <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
          <div class="m-exp-grid">${buttonsHtml}</div>
        </div>
      `;

      const syncExpButtonsInPlace = () => {
        const slotNow = getActiveFormSlot();
        mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-exp]').forEach((b) => {
          const id = b.dataset.mExp || '';
          b.classList.toggle('is-active', slotNow.activeExpSet.has(id));
        });
      };

      mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-ecat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mobileExpCatFilter = btn.dataset.mEcat || 'ALL';
          renderMobileDeck();
        });
      });
      mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-exp]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const expId = btn.dataset.mExp;
          if (!expId) return;
          const slotNow = getActiveFormSlot();
          if (slotNow.activeExpSet.has(expId)) {
            slotNow.activeExpSet.delete(expId);
            const remaining = [...slotNow.activeExpSet];
            slotNow.lastToggledExpId = remaining[remaining.length - 1] || '';
          } else {
            // Instant toggle on phone — max 3 active, zero flying particles!
            activateExpressionWithLimit(slotNow, expId);
          }
          // Toggle classes in place so soft flame underline ignites smoothly!
          syncExpButtonsInPlace();
        });
      });
    }
  } else if (targetStage === 2) {
    // TALENT STAGE 2: MEDIA (Sleek touch-friendly video card + voice cues + schedule)
    const mediaCfg = getActiveMediaConfig();
    const videoTitle = activePhase === 'predebut' ? mediaCfg.videoTitle : (mediaCfg.liveVideoTitle ?? mediaCfg.videoTitle);
    const voiceHtml =
      activePhase === 'predebut'
        ? `<div class="m-lore" style="margin-bottom:10px;opacity:0.65;">VOICE SAMPLES UNLOCK AT DEBUT</div>`
        : mediaCfg.voiceCues?.length
        ? `<div class="m-voice-row">${mediaCfg.voiceCues
            .map(
              (cue) => `
              <button type="button" class="m-voice-btn ${activeCueId === cue.id ? 'is-active' : ''}" data-m-cue="${escMobileHtml(cue.id)}" data-m-audio="${escMobileHtml(cue.audioUrl || '')}">
                <span class="m-eq"><i></i><i></i><i></i></span>
                <span>${escMobileHtml(cue.label)}</span>
              </button>`
            )
            .join('')}</div>`
        : '';

    const schedHtml = getActiveSchedule()
      .map(
        (row) => `
        <div class="m-sched-row">
          <span class="m-sched-day">${escMobileHtml(row.day)}</span>
          <span class="m-sched-time">${escMobileHtml(formatLocalScheduleTime(row.utcHour, row.utcMinute))}</span>
          <span class="m-sched-show">${escMobileHtml(row.show)}</span>
        </div>`
      )
      .join('');

    mobileStageDeck.innerHTML = `
      <div class="m-head">
        <div class="m-kicker">${activePhase === 'predebut' ? 'PREVIEW AND BROADCAST' : 'VOICE SAMPLES AND SCHEDULE'}</div>
        <div class="m-title-row"><span class="m-title">MEDIA</span></div>
      </div>
      <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
        ${buildInlineMobileVideoHtml(videoTitle || 'ORIGIN PV')}
        ${voiceHtml}
        <div class="m-sched-list">${schedHtml}</div>
      </div>
    `;

    bindInlineMobileVideo(mobileStageDeck, videoTitle || 'ORIGIN PV');
    mobileStageDeck.querySelectorAll<HTMLButtonElement>('[data-m-cue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        triggerVoiceCue(btn.dataset.mCue || '', btn.dataset.mAudio || '');
        renderMobileDeck();
      });
    });
  } else {
    // TALENT STAGE 3: LINKS (Big, centered, finger-friendly touch cards with crisp SVG icons)
    const linksHtml = getActiveLinks()
      .slice(0, 12)
      .map(
        (lnk) => `
        <a class="m-link-card" href="${escMobileHtml(lnk.url)}" target="_blank" rel="noopener noreferrer">
          ${makeBrandSvg(lnk.id)}
          <span>${escMobileHtml(lnk.label)}</span>
        </a>`
      )
      .join('');
    mobileStageDeck.innerHTML = `
      <div class="m-head">
        <div class="m-kicker">${activeMode === 'duo' ? 'UNIT CHANNELS' : 'OFFICIAL CHANNELS'}</div>
        <div class="m-title-row"><span class="m-title">LINKS</span></div>
      </div>
      <div class="m-scroll" data-stage-key="${escMobileHtml(stageKey)}">
        <div class="m-lore">${
          activeMode === 'duo'
            ? 'Official unit streams, shared broadcasts, and fan community.'
            : 'Official channels, live streams, and fan community.'
        }</div>
        <div class="m-links-grid">${linksHtml}</div>
      </div>
    `;
  }

  const nextScrollEl = mobileStageDeck.querySelector('.m-scroll') as HTMLElement | null;
  if (nextScrollEl && keepScrollTop > 0) {
    nextScrollEl.scrollTop = keepScrollTop;
  }
}

// ============================================================================
// 6. DUAL-PHASE LIVE2D SHADER, 2ND CLOSEUP RENDER, MANIFEST & MULTI-MODEL LOADER
// ============================================================================
Filter.defaultOptions.resolution = 'inherit';

const CHAR_SHOWCASE_FRAG = /* glsl */ `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec2 uViewport;
uniform vec4 uUiVeilRect;
uniform float uUiVeilStrength;
uniform float uTime;
uniform float uDissolve;
uniform float uSilhouette;
uniform float uTransPulse;
uniform float uScanPulse;
uniform vec4 uScanRect;
uniform float uImpactVeil;
uniform float uCancelWave;
uniform vec2 uImpactCenter;
uniform vec3 uAccentB;
uniform vec2 uTexelSize;
uniform vec3 uRimColor;
uniform vec3 uAmbientColor;
uniform vec2 uLightDir;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.05 + vec2(0.13, -0.27);
    a *= 0.5;
  }
  return v;
}

void main() {
  float localBuild = 1.0;
  float streaks = 0.0;
  vec2 teleUv = vTextureCoord;

  if (uDissolve < 0.995) {
    float silkNoise = fbm(vec2(vTextureCoord.x * 7.5, vTextureCoord.y * 4.0 - uTime * 1.4));
    streaks = fbm(vec2(vTextureCoord.x * 26.0, vTextureCoord.y * 3.0 - uTime * 2.8));

    float waveFront = (1.0 - vTextureCoord.y) * 0.58 + silkNoise * 0.28 + streaks * 0.14;
    localBuild = clamp((uDissolve * 1.28 - waveFront) / 0.22, 0.0, 1.0);
    if (localBuild <= 0.004) {
      finalColor = vec4(0.0);
      return;
    }

    float vaporLift = (1.0 - localBuild) * 0.032;
    teleUv = clamp(vTextureCoord + vec2((silkNoise - 0.5) * vaporLift * 0.6, vaporLift), vec2(0.0), vec2(1.0));
  }

  vec2 screenUv = vec2(
    gl_FragCoord.x / max(uViewport.x, 1.0),
    1.0 - gl_FragCoord.y / max(uViewport.y, 1.0)
  );
  float screenAspect = uViewport.x / max(uViewport.y, 1.0);

  // Expanding shockwave UV ripple across the live mesh when an anime expression bolt strikes!
  float impactRing = 0.0;
  float impactPhase = 0.0;
  if (uImpactVeil > 0.005) {
    impactPhase = sin(clamp(uImpactVeil, 0.0, 1.0) * 3.14159265);
    vec2 ringD = (screenUv - uImpactCenter) * vec2(screenAspect, 1.0);
    float ringLen = length(ringD);
    float ringR = (1.0 - uImpactVeil) * 0.34;
    impactRing = exp(-abs(ringLen - ringR) * 28.0);
    vec2 ringDir = ringLen > 0.004 ? (ringD / ringLen) : vec2(1.0, 0.0);
    float silkRipple = sin(screenUv.y * 26.0 - uTime * 7.0) * 0.0022 * impactPhase;
    vec2 distort = ringDir * impactRing * impactPhase * 0.0090 + vec2(silkRipple, 0.0);
    teleUv = clamp(teleUv + distort, vec2(0.0), vec2(1.0));
  }

  vec4 tex = texture(uTexture, teleUv);
  if (tex.a < 0.012) {
    finalColor = vec4(0.0);
    return;
  }

  // Clamp unpremultiplied RGB safely so mobile GPUs never explode alpha edges into white dots
  vec3 baseRgb = clamp(tex.rgb / max(tex.a, 0.045), 0.0, 1.0);
  float solidEdge = smoothstep(0.08, 0.42, tex.a);

  vec2 stepPx = uTexelSize * 2.0;
  float aL = texture(uTexture, clamp(teleUv - vec2(stepPx.x, 0.0), vec2(0.0), vec2(1.0))).a;
  float aR = texture(uTexture, clamp(teleUv + vec2(stepPx.x, 0.0), vec2(0.0), vec2(1.0))).a;
  float aU = texture(uTexture, clamp(teleUv + vec2(0.0, stepPx.y), vec2(0.0), vec2(1.0))).a;
  float aD = texture(uTexture, clamp(teleUv - vec2(0.0, stepPx.y), vec2(0.0), vec2(1.0))).a;

  // NaN-proof gradient & true outer-silhouette boundary mask:
  // Adjacent Live2D meshes butt together at ~0.75 alpha inside the body; gating by minNeighborA < 0.44
  // ensures ONLY the true outer character silhouette receives rim light (zero white dotted seams inside!)
  vec2 grad = vec2(aL - aR, aD - aU);
  float gradLen = length(grad);
  vec2 edgeNormal = gradLen > 0.005 ? (grad / gradLen) : vec2(0.0, 1.0);
  float minNeighborA = min(min(aL, aR), min(aU, aD));
  float outerBoundary = smoothstep(0.44, 0.02, minNeighborA) * smoothstep(0.03, 0.22, gradLen);
  float edgeMask = outerBoundary * solidEdge;

  vec2 lightDirNorm = length(uLightDir) > 0.005 ? normalize(uLightDir) : vec2(-0.65, -0.75);
  float directionalRim = pow(max(dot(edgeNormal, lightDirNorm), 0.001), 1.35) * edgeMask;
  float backRim = pow(max(dot(edgeNormal, -lightDirNorm), 0.001), 2.1) * edgeMask * 0.45;

  float luma = dot(baseRgb, vec3(0.299, 0.587, 0.114));
  float shadowWeight = 1.0 - smoothstep(0.08, 0.65, luma);
  vec3 gradedRgb = mix(baseRgb, baseRgb * 0.87 + uAmbientColor * 0.13, shadowWeight * 0.54);

  vec3 silColor = uAmbientColor * 0.45 + uRimColor * (edgeMask * (0.45 + 0.15 * sin(uTime * 2.0)));
  gradedRgb = mix(gradedRgb, silColor, uSilhouette);

  float lowerFog = smoothstep(0.76, 1.0, vTextureCoord.y) * 0.20;
  gradedRgb = mix(gradedRgb, uAmbientColor * 1.45, lowerFog);
  gradedRgb += uRimColor * (directionalRim * 0.66 + backRim * 0.34);

  if (uTransPulse > 0.001 && uTransPulse < 0.999) {
    float wave = exp(-abs(vTextureCoord.y - uTransPulse) * 18.0) * sin(uTransPulse * 3.14159);
    gradedRgb += uRimColor * wave * (0.20 + edgeMask * 0.50);
  }

  if (uScanPulse > 0.001 && uScanRect.z > uScanRect.x) {
    vec2 center = (uScanRect.xy + uScanRect.zw) * 0.5;
    vec2 halfSize = max((uScanRect.zw - uScanRect.xy) * 0.5, vec2(0.02));
    vec2 normD = (vTextureCoord - center) / halfSize;
    float boxMask = exp(-dot(normD, normD) * 0.85);
    float scanY = mix(uScanRect.y - 0.04, uScanRect.w + 0.04, 1.0 - uScanPulse);
    float beam = exp(-abs(vTextureCoord.y - scanY) * 42.0) * boxMask;
    float rimFocus = boxMask * (0.35 + edgeMask * 0.95) * sin(uScanPulse * 3.14159265);
    vec3 scanCol = mix(uRimColor, vec3(1.0, 0.94, 0.82), 0.45);
    gradedRgb += scanCol * (beam * 0.92 + rimFocus * 0.42);
  }

  // Anime Spell Impact Ring + Chromatic Rim Shimmer on the main Live2D mesh
  if (uImpactVeil > 0.005) {
    float hiGlow = smoothstep(0.48, 0.95, luma);
    vec3 impactCol = mix(uRimColor, uAccentB, 0.38);
    gradedRgb += impactCol * (impactRing * 1.05 + edgeMask * 0.85) * impactPhase;
    gradedRgb += vec3(1.0, 0.96, 0.90) * (impactRing * 0.42 + hiGlow * 0.28) * impactPhase;
  }

  // Silk Vertical Dispel Wave when toggling an expression OFF
  if (uCancelWave > 0.005) {
    float cancelPhase = sin(clamp(uCancelWave, 0.0, 1.0) * 3.14159265);
    float washY = mix(0.08, 0.92, 1.0 - uCancelWave);
    float silkBand = exp(-abs(screenUv.y - washY) * 22.0);
    float fineMist = noise(vec2(screenUv.x * 16.0, screenUv.y * 8.0 + uTime * 3.0));
    vec3 dispelCol = mix(uAccentB * 1.25, vec3(0.95, 0.93, 0.98), 0.54);
    gradedRgb = mix(gradedRgb, gradedRgb * 0.84 + dispelCol * 0.24, silkBand * cancelPhase * 0.58);
    gradedRgb += dispelCol * (silkBand * (0.50 + 0.32 * fineMist) + edgeMask * 0.44) * cancelPhase;
  }

  float edgePhase = sin(localBuild * 3.14159265) * (1.0 - smoothstep(0.92, 1.0, uDissolve));
  vec3 summonTint = mix(uRimColor, vec3(0.98, 0.94, 0.86), 0.35);
  gradedRgb = mix(gradedRgb, summonTint * (0.68 + 0.65 * pow(max(streaks, 1e-4), 1.6)), edgePhase * 0.72);

  // Soft editorial atmospheric veil ONLY where wide wings/accessories intrude behind the text column
  float veilFade = 0.0;
  if (uUiVeilStrength > 0.005) {
    float inX = smoothstep(uUiVeilRect.x - 0.04, uUiVeilRect.x + 0.06, screenUv.x) *
                (1.0 - smoothstep(uUiVeilRect.z - 0.07, uUiVeilRect.z + 0.05, screenUv.x));
    float inY = smoothstep(uUiVeilRect.y - 0.06, uUiVeilRect.y + 0.06, screenUv.y) *
                (1.0 - smoothstep(uUiVeilRect.w - 0.06, uUiVeilRect.w + 0.06, screenUv.y));
    veilFade = clamp(inX * inY * uUiVeilStrength, 0.0, 1.0);
    gradedRgb = mix(gradedRgb, vec3(0.024, 0.024, 0.036) + uAmbientColor * 0.45, veilFade * 0.82);
  }

  // Seal ONLY strictly interior Porter-Duff mesh butt-seams (~0.75 alpha surrounded by solid body)
  // while preserving 100% untouched smooth anti-aliased alpha along the outer character silhouette!
  float interiorMask = smoothstep(0.38, 0.72, minNeighborA) * smoothstep(0.18, 0.55, tex.a);
  float outBaseAlpha = mix(tex.a, mix(tex.a, 1.0, interiorMask), uSilhouette);
  float finalAlpha = outBaseAlpha * smoothstep(0.0, 0.75, localBuild) * mix(1.0, 0.34, veilFade);
  finalColor = vec4(gradedRgb * finalAlpha, finalAlpha);
}
`;

const showcaseFilter = Filter.from({
  gl: { vertex: defaultFilterVert, fragment: CHAR_SHOWCASE_FRAG },
  resolution: Math.min(dpr, 1.0),
  antialias: activePhase === 'predebut' ? 'on' : 'off',
  resources: {
    charUniforms: {
      uViewport: { value: new Float32Array([window.innerWidth * dpr, window.innerHeight * dpr]), type: 'vec2<f32>' },
      uUiVeilRect: { value: new Float32Array([0.0, 0.14, 0.47, 0.88]), type: 'vec4<f32>' },
      uUiVeilStrength: { value: 0, type: 'f32' },
      uTime: { value: 0, type: 'f32' },
      uDissolve: { value: 0, type: 'f32' },
      uSilhouette: { value: activePhase === 'predebut' ? 1.0 : 0.0, type: 'f32' },
      uTransPulse: { value: 0, type: 'f32' },
      uScanPulse: { value: 0, type: 'f32' },
      uScanRect: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
      uImpactVeil: { value: 0, type: 'f32' },
      uCancelWave: { value: 0, type: 'f32' },
      uImpactCenter: { value: new Float32Array([0.33, 0.48]), type: 'vec2<f32>' },
      uAccentB: { value: new Float32Array([0.77, 0.23, 0.24]), type: 'vec3<f32>' },
      uTexelSize: { value: new Float32Array([1 / window.innerWidth, 1 / window.innerHeight]), type: 'vec2<f32>' },
      uRimColor: { value: new Float32Array([0.78, 0.77, 0.83]), type: 'vec3<f32>' },
      uAmbientColor: { value: new Float32Array([0.07, 0.07, 0.10]), type: 'vec3<f32>' },
      uLightDir: { value: new Float32Array([-0.55, -0.60]), type: 'vec2<f32>' }
    }
  }
});

// Dedicated silk-vapor unsummon filter used ONLY for Partner 2's clean intro exit before Partner 1 moves
const duoP2ExitFilter = Filter.from({
  gl: { vertex: defaultFilterVert, fragment: CHAR_SHOWCASE_FRAG },
  resolution: Math.min(dpr, 0.85),
  antialias: 'off',
  resources: {
    charUniforms: {
      uViewport: { value: new Float32Array([window.innerWidth * dpr, window.innerHeight * dpr]), type: 'vec2<f32>' },
      uUiVeilRect: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
      uUiVeilStrength: { value: 0, type: 'f32' },
      uTime: { value: 0, type: 'f32' },
      uDissolve: { value: 1.0, type: 'f32' },
      uSilhouette: { value: 0, type: 'f32' },
      uTransPulse: { value: 0, type: 'f32' },
      uScanPulse: { value: 0, type: 'f32' },
      uScanRect: { value: new Float32Array([0, 0, 0, 0]), type: 'vec4<f32>' },
      uImpactVeil: { value: 0, type: 'f32' },
      uCancelWave: { value: 0, type: 'f32' },
      uImpactCenter: { value: new Float32Array([0.33, 0.48]), type: 'vec2<f32>' },
      uAccentB: { value: new Float32Array([0.77, 0.23, 0.24]), type: 'vec3<f32>' },
      uTexelSize: { value: new Float32Array([1 / window.innerWidth, 1 / window.innerHeight]), type: 'vec2<f32>' },
      uRimColor: { value: new Float32Array([0.78, 0.77, 0.83]), type: 'vec3<f32>' },
      uAmbientColor: { value: new Float32Array([0.07, 0.07, 0.10]), type: 'vec3<f32>' },
      uLightDir: { value: new Float32Array([0.55, -0.60]), type: 'vec2<f32>' }
    }
  }
});

interface RawCubismModel {
  canvasinfo?: {
    CanvasWidth?: number;
    CanvasHeight?: number;
    PixelsPerUnit?: number;
    CanvasOriginX?: number;
    CanvasOriginY?: number;
    canvasWidth?: number;
    canvasHeight?: number;
    pixelsPerUnit?: number;
    canvasOriginX?: number;
    canvasOriginY?: number;
  };
  drawables?: {
    count: number;
    opacities: Float32Array;
    vertexCounts: Int32Array;
    vertexPositions: Float32Array[];
  };
  parameters: {
    count: number;
    ids: string[];
    values: Float32Array;
    minimumValues: Float32Array;
    maximumValues: Float32Array;
    defaultValues: Float32Array;
  };
  parts: {
    count: number;
    ids: string[];
    opacities: Float32Array;
  };
  update: () => void;
}

const CLOSEUP_MODEL_FRAG = /* glsl */ `
precision highp float;
in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;
uniform vec2 uViewport;
uniform float uTime;
uniform float uAlpha;
uniform float uSummon;
uniform float uMorphVeil;
uniform float uCancelWave;
uniform vec2 uTexelSize;
uniform vec3 uRimColor;
uniform vec3 uAccentB;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  if (uAlpha <= 0.004 || uSummon <= 0.004) {
    finalColor = vec4(0.0);
    return;
  }

  vec2 screenUv = vec2(
    gl_FragCoord.x / max(uViewport.x, 1.0),
    1.0 - gl_FragCoord.y / max(uViewport.y, 1.0)
  );
  vec2 areaUv = vec2(clamp(screenUv.x / 0.365, 0.0, 1.0), clamp(screenUv.y, 0.0, 1.0));
  float screenAspect = uViewport.x / max(uViewport.y, 1.0);

  float summonBuild = 1.0;
  float summonStreak = 0.0;
  vec2 driftUv = vTextureCoord;
  if (uSummon < 0.995) {
    float silk = noise(vec2(areaUv.x * 9.0, areaUv.y * 5.0 - uTime * 2.2));
    summonStreak = noise(vec2(areaUv.x * 26.0, areaUv.y * 3.5 - uTime * 3.4));
    float waveFront = (1.0 - areaUv.y) * 0.66 + silk * 0.24 + summonStreak * 0.10;
    summonBuild = clamp((uSummon * 1.30 - waveFront) / 0.24, 0.0, 1.0);
    if (summonBuild <= 0.004) {
      finalColor = vec4(0.0);
      return;
    }
    float lift = (1.0 - summonBuild) * 0.030;
    driftUv = clamp(driftUv + vec2((silk - 0.5) * lift * 0.7, lift), 0.0, 1.0);
  }

  if (uMorphVeil > 0.005) {
    float ripple = sin(areaUv.y * 18.0 - uTime * 3.5) * 0.0018 * uMorphVeil;
    driftUv.x = clamp(driftUv.x + ripple, 0.0, 1.0);
  }

  vec4 tex = texture(uTexture, driftUv);
  if (tex.a <= 0.004) {
    finalColor = vec4(0.0);
    return;
  }

  float rightFeather = 1.0 - smoothstep(0.66, 0.98, areaUv.x);
  float leftFeather = smoothstep(0.0, 0.08, areaUv.x);
  float topFeather = smoothstep(0.03, 0.14, areaUv.y);
  float botFeather = 1.0 - smoothstep(0.78, 0.97, areaUv.y);
  float mask = rightFeather * leftFeather * topFeather * botFeather * uAlpha * smoothstep(0.0, 0.72, summonBuild);
  if (mask <= 0.004) {
    finalColor = vec4(0.0);
    return;
  }

  vec3 rgb = tex.rgb / max(tex.a, 0.001);

  vec2 stepPx = uTexelSize * (1.8 + uMorphVeil * 1.4);
  vec4 sL = texture(uTexture, clamp(driftUv - vec2(stepPx.x, 0.0), 0.0, 1.0));
  vec4 sR = texture(uTexture, clamp(driftUv + vec2(stepPx.x, 0.0), 0.0, 1.0));
  vec4 sU = texture(uTexture, clamp(driftUv + vec2(0.0, stepPx.y), 0.0, 1.0));
  vec4 sD = texture(uTexture, clamp(driftUv - vec2(0.0, stepPx.y), 0.0, 1.0));

  float edgeMask = clamp(1.0 - min(min(sL.a, sR.a), min(sU.a, sD.a)), 0.0, 1.0);
  vec3 softBloom = (sL.rgb + sR.rgb + sU.rgb + sD.rgb) * 0.25;

  float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
  vec3 lunarTint = vec3(0.557, 0.518, 0.722);
  vec3 etherealRgb = mix(rgb, mix(rgb * 0.88 + lunarTint * 0.18, softBloom * 1.04, 0.24), 0.44);

  etherealRgb.r = mix(etherealRgb.r, sL.rgb.r / max(sL.a, 0.001), edgeMask * 0.22);
  etherealRgb.b = mix(etherealRgb.b, sR.rgb.b / max(sR.a, 0.001), edgeMask * 0.22);

  float hiGlow = smoothstep(0.55, 0.95, luma);
  etherealRgb += mix(uRimColor, vec3(0.96, 0.93, 0.88), 0.45) * (hiGlow * 0.12 + edgeMask * 0.36);

  if (uMorphVeil > 0.005) {
    float veilPhase = sin(uMorphVeil * 3.14159265);
    vec2 ringD = (screenUv - vec2(0.175, 0.50)) * vec2(screenAspect, 1.0);
    float impactRing = exp(-abs(length(ringD) - (1.0 - uMorphVeil) * 0.26) * 26.0);
    vec3 impactCol = mix(uRimColor, uAccentB, 0.36);
    etherealRgb += impactCol * (impactRing * 0.78 + edgeMask * 0.72) * veilPhase;
    etherealRgb += vec3(1.0, 0.96, 0.88) * hiGlow * veilPhase * 0.24;
  }

  if (uCancelWave > 0.005) {
    float cancelPhase = sin(uCancelWave * 3.14159265);
    float washY = mix(0.08, 0.92, 1.0 - uCancelWave);
    float silkBand = exp(-abs(areaUv.y - washY) * 24.0);
    float fineMist = noise(vec2(areaUv.x * 16.0, areaUv.y * 8.0 + uTime * 3.0));
    vec3 dispelCol = mix(lunarTint * 1.35, vec3(0.95, 0.93, 0.98), 0.52);
    etherealRgb = mix(etherealRgb, etherealRgb * 0.82 + dispelCol * 0.28, silkBand * cancelPhase * 0.65);
    etherealRgb += dispelCol * (silkBand * (0.55 + 0.35 * fineMist) + edgeMask * 0.48) * cancelPhase;
  }

  if (uSummon < 0.995) {
    float edgePhase = sin(summonBuild * 3.14159265) * (1.0 - smoothstep(0.90, 1.0, uSummon));
    vec3 summonGlow = mix(uRimColor, lunarTint, 0.35) * (0.78 + 0.65 * pow(max(summonStreak, 1e-4), 1.5));
    etherealRgb = mix(etherealRgb, summonGlow, clamp(edgePhase * 0.78, 0.0, 0.92));
  }

  float outA = tex.a * mask * 0.92;
  finalColor = vec4(etherealRgb * outA, outA);
}
`;

const closeupFilter = Filter.from({
  gl: { vertex: defaultFilterVert, fragment: CLOSEUP_MODEL_FRAG },
  resolution: Math.min(0.85, 840 / Math.max(1, window.innerHeight)),
  antialias: 'on',
  resources: {
    closeupUniforms: {
      uViewport: { value: new Float32Array([window.innerWidth * dpr, window.innerHeight * dpr]), type: 'vec2<f32>' },
      uTime: { value: 0, type: 'f32' },
      uAlpha: { value: 0, type: 'f32' },
      uSummon: { value: 0, type: 'f32' },
      uMorphVeil: { value: 0, type: 'f32' },
      uCancelWave: { value: 0, type: 'f32' },
      uTexelSize: {
        value: new Float32Array([1 / Math.max(1, window.innerWidth * 0.365), 1 / Math.max(1, window.innerHeight)]),
        type: 'vec2<f32>'
      },
      uRimColor: { value: new Float32Array([0.78, 0.77, 0.83]), type: 'vec3<f32>' },
      uAccentB: { value: new Float32Array([0.77, 0.23, 0.24]), type: 'vec3<f32>' }
    }
  }
});

let pixiApp: Application | null = null;
let mainLayer: Container | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cubismModuleRef: any = null;
let bootConfigReady = false;
let modelReady = false;
let currentMouthOpen = 0;
let liveWindPush = 0;
let talentSummonClock = 99;
let loadSessionToken = 0;

// Smooth Desktop Stage 1 Expression Zoom Camera (operates directly on the single main model — zero duplicate rig!)
let deskExpZoomBlend = 0;
let deskFocusInit = false;
let deskFocusLX = 0;
let deskFocusLY = -220;
let deskFocusSpan = 320;
let mainImpactCenterU = 0.33;
let mainImpactCenterV = 0.48;

function parseTalentHeightCm(talent: TalentProfile): number {
  const sp = talent.specs.find((s) => /height/i.test(s.label));
  if (!sp) return 160;
  const m = sp.value.match(/(\d{2,3}(?:\.\d+)?)/);
  if (!m) return 160;
  return THREE.MathUtils.clamp(Number(m[1]), 135, 195);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const col = new THREE.Color().setHSL(((h % 1) + 1) % 1, THREE.MathUtils.clamp(s, 0.22, 0.68), THREE.MathUtils.clamp(l, 0.44, 0.68));
  return `#${col.getHexString()}`;
}

async function extractModelSignatureColors(
  texUrl: string,
  fallbackA: string,
  fallbackB: string
): Promise<[string, string]> {
  if (!texUrl) return [fallbackA, fallbackB];
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = texUrl;
    });
    const sz = 64;
    const c = document.createElement('canvas');
    c.width = sz;
    c.height = sz;
    const ctx = c.getContext('2d');
    if (!ctx) return [fallbackA, fallbackB];
    ctx.drawImage(img, 0, 0, sz, sz);
    const data = ctx.getImageData(0, 0, sz, sz).data;

    const BINS = 24;
    const weight = new Float32Array(BINS);
    const sumH = new Float32Array(BINS);
    const sumS = new Float32Array(BINS);
    const sumL = new Float32Array(BINS);

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 140) continue;
      const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (s < 0.20 || l < 0.16 || l > 0.86) continue;
      // Gently de-emphasize warm skin tones so hair/outfit signature color wins
      const isSkin = h > 0.02 && h < 0.11 && l > 0.62 && s < 0.52;
      const w = (isSkin ? 0.18 : 1.0) * (s * s) * (1.0 - Math.abs(l - 0.54) * 1.15);
      if (w <= 0) continue;
      const bin = Math.min(BINS - 1, Math.floor(h * BINS));
      weight[bin] += w;
      sumH[bin] += h * w;
      sumS[bin] += s * w;
      sumL[bin] += l * w;
    }

    let bestA = -1;
    for (let b = 0; b < BINS; b++) {
      if (weight[b] > 0.25 && (bestA < 0 || weight[b] > weight[bestA])) bestA = b;
    }
    if (bestA < 0) return [fallbackA, fallbackB];

    let bestB = -1;
    for (let b = 0; b < BINS; b++) {
      const dist = Math.min(Math.abs(b - bestA), BINS - Math.abs(b - bestA));
      if (dist >= 3 && weight[b] > 0.18 && (bestB < 0 || weight[b] > weight[bestB])) {
        bestB = b;
      }
    }

    const hA = sumH[bestA] / weight[bestA];
    const sA = Math.min(0.62, Math.max(0.32, sumS[bestA] / weight[bestA] * 0.86));
    const lA = Math.min(0.66, Math.max(0.50, sumL[bestA] / weight[bestA]));
    const colA = hslToHex(hA, sA, lA);

    const colB =
      bestB >= 0
        ? hslToHex(
            sumH[bestB] / weight[bestB],
            Math.min(0.58, Math.max(0.28, (sumS[bestB] / weight[bestB]) * 0.82)),
            Math.min(0.64, Math.max(0.46, sumL[bestB] / weight[bestB]))
          )
        : '#c8c4d4';

    return [colA, colB];
  } catch {
    return [fallbackA, fallbackB];
  }
}

function measureSlotMetrics(slot: ModelSlot, talent: TalentProfile): void {
  slot.heightCm = parseTalentHeightCm(talent);
  if (!slot.model) return;
  const mh = slot.model.internalModel?.originalHeight || slot.model.height || 2800;
  const mw = slot.model.internalModel?.originalWidth || slot.model.width || 2000;
  slot.origWidth = Math.max(300, mw);
  slot.origHeight = Math.max(300, mh);
  slot.headTopFrac = 0.08;
  slot.feetBotFrac = 0.96;
  slot.bodySpanFrac = 0.88;
  slot.bodyCenterXFrac = 0.50;
  slot.widthAspect = THREE.MathUtils.clamp(mw / slot.origHeight, 0.45, 1.5);

  try {
    const core = slot.model.internalModel?.coreModel;
    const rawModel = (typeof core?.getModel === 'function' ? core.getModel() : core?._model) as RawCubismModel | undefined;
    if (rawModel?.parameters && Object.keys(slot.initParamOverrides).length > 0) {
      const pIds = rawModel.parameters.ids;
      const pVals = rawModel.parameters.values;
      for (const [k, v] of Object.entries(slot.initParamOverrides)) {
        const lk = k.toLowerCase();
        for (let pi = 0; pi < pIds.length; pi++) {
          if (String(pIds[pi]).toLowerCase() === lk) {
            pVals[pi] = v;
          }
        }
      }
    }
    if (rawModel && typeof rawModel.update === 'function') {
      rawModel.update();
    }

    const ci = rawModel?.canvasinfo;
    const dr = rawModel?.drawables;
    const cw = ci?.CanvasWidth ?? ci?.canvasWidth ?? 0;
    const ch = ci?.CanvasHeight ?? ci?.canvasHeight ?? 0;
    const ppu = ci?.PixelsPerUnit ?? ci?.pixelsPerUnit ?? 0;
    if (dr && cw > 0 && ch > 0 && ppu > 0) {
      // IMPORTANT: CubismInternalModel.modelTransform ALWAYS places Cubism origin (0,0) at (cw * 0.5, ch * 0.5)
      // (ignoring CanvasOriginX / CanvasOriginY!). Measuring against (0.5, 0.5) matches actual rendered Pixi pixels 1:1.
      let minYFrac = 4.0;
      let maxYFrac = -4.0;
      let minXFrac = 4.0;
      let maxXFrac = -4.0;

      for (let i = 0; i < dr.count; i++) {
        if ((dr.opacities[i] ?? 0) < 0.05) continue;
        const vCount = dr.vertexCounts[i] ?? 0;
        const verts = dr.vertexPositions[i];
        if (!verts || vCount <= 0) continue;

        let dMinX = 4.0;
        let dMaxX = -4.0;
        let dMinY = 4.0;
        let dMaxY = -4.0;
        for (let v = 0; v < vCount * 2; v += 2) {
          const xf = 0.5 + (verts[v] * ppu) / cw;
          const yf = 0.5 - (verts[v + 1] * ppu) / ch;
          if (xf < dMinX) dMinX = xf;
          if (xf > dMaxX) dMaxX = xf;
          if (yf < dMinY) dMinY = yf;
          if (yf > dMaxY) dMaxY = yf;
        }
        // Skip full-canvas background planes / sample overlay rectangles
        if (dMaxX - dMinX > 0.94 && dMaxY - dMinY > 0.94) continue;
        if (dMinX < minXFrac) minXFrac = dMinX;
        if (dMaxX > maxXFrac) maxXFrac = dMaxX;
        if (dMinY < minYFrac) minYFrac = dMinY;
        if (dMaxY > maxYFrac) maxYFrac = dMaxY;
      }

      if (maxYFrac > minYFrac + 0.08 && maxXFrac > minXFrac + 0.05) {
        // Keep true rendered head/feet bounds (including models whose CanvasOriginY != 0.5*ch)
        slot.headTopFrac = THREE.MathUtils.clamp(minYFrac, -0.75, 1.45);
        slot.feetBotFrac = THREE.MathUtils.clamp(maxYFrac, slot.headTopFrac + 0.10, 2.25);
        slot.bodySpanFrac = THREE.MathUtils.clamp(slot.feetBotFrac - slot.headTopFrac, 0.14, 1.40);
        slot.bodyCenterXFrac = THREE.MathUtils.clamp((minXFrac + maxXFrac) * 0.5, -0.25, 1.25);
        const spanW = Math.max(0.1, (maxXFrac - minXFrac) * cw);
        const spanH = Math.max(0.1, slot.bodySpanFrac * ch);
        slot.widthAspect = THREE.MathUtils.clamp(spanW / spanH, 0.40, 1.75);
      }
    }
  } catch {
    // Keep clean default metrics
  }
}

function fitSlotScale(slot: ModelSlot): void {
  if (!slot.model) return;
  slot.model.scale.set(1);
  const mh = slot.model.internalModel?.originalHeight || slot.model.height || 2800;
  slot.origHeight = Math.max(300, mh);
  // Normalize scale by actual visible body height AND gently scale down waist-up/half-body rigs (cw/ch > 0.82)
  const refSpan = 0.88;
  const rawBoost = refSpan / THREE.MathUtils.clamp(slot.bodySpanFrac, 0.20, 1.12);
  const canvasAspect = slot.origWidth / Math.max(1, slot.origHeight);
  const halfBodyCap = canvasAspect > 0.82 ? THREE.MathUtils.clamp(0.74 / canvasAspect, 0.62, 0.94) : 1.0;
  const wideCap = slot.widthAspect > 0.96 ? Math.max(0.64, 0.96 / slot.widthAspect) : 1.0;
  const normBoost = THREE.MathUtils.clamp(rawBoost * halfBodyCap * wideCap, 0.58, 2.35);
  slot.baseScale = (window.innerHeight / slot.origHeight) * normBoost;
}

function getSlotModelX(slot: ModelSlot, targetScreenX: number, scalePx: number): number {
  return targetScreenX - (slot.bodyCenterXFrac - 0.5) * (slot.origWidth * scalePx);
}

function getSlotModelYForHead(slot: ModelSlot, targetHeadScreenY: number, scalePx: number): number {
  return targetHeadScreenY - (slot.headTopFrac - 0.20) * (slot.origHeight * scalePx);
}

function getSlotModelYForFeet(
  slot: ModelSlot,
  targetFeetScreenY: number,
  minHeadScreenY: number,
  scalePx: number
): number {
  const canvasScreenH = slot.origHeight * scalePx;
  const yByFeet = targetFeetScreenY - (slot.feetBotFrac - 0.20) * canvasScreenH;
  const yByHead = minHeadScreenY - (slot.headTopFrac - 0.20) * canvasScreenH;
  return Math.max(yByFeet, yByHead);
}

function getSlotVisualCenterYFrac(slot: ModelSlot, modelY: number, scalePx: number, H: number): number {
  const canvasScreenH = slot.origHeight * scalePx;
  const chestY = modelY + (slot.headTopFrac + slot.bodySpanFrac * 0.26 - 0.20) * canvasScreenH;
  return THREE.MathUtils.clamp(chestY / Math.max(1, H), 0.14, 0.84);
}

function fitAllLoadedSlots(): void {
  fitSlotScale(primarySlot);
  fitSlotScale(secondarySlot);
}

function unloadCloseupModel(_destroyTarget = false): void {
  deskExpZoomBlend = 0;
  deskFocusInit = false;
  closeupVis = 0;
  closeupSummon = 0;
  closeupMorphVeil = 0;
  closeupCancelWave = 0;
  previewFocusInitialized = false;
}

const mobileCappedTexCache = new Map<string, Texture>();
const slotHeavyRigMap = new WeakMap<ModelSlot, boolean>();
const slotFastRendererMap = new WeakMap<ModelSlot, FastCubismController>();

function isActiveMobileHeavyRig(): boolean {
  if (!isPortrait) return false;
  const activeSlot =
    activeMode === 'duo' && duoActiveIdx === 1 && secondarySlot.model ? secondarySlot : primarySlot;
  return Boolean(slotHeavyRigMap.get(activeSlot));
}

function syncActiveLive2dResolution(): void {
  if (!pixiApp?.renderer) return;
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  const base = computeViewportScales().l2dScale;
  let target = base;
  // Never pre-downgrade flagship phones on heavy rigs (batched highp renderer + frustum culling handles full Retina!);
  // only step down gently if the live FPS governor observes sustained lag (<34 FPS) on a weaker GPU.
  if (isPortrait && mobilePerfTier >= 1) {
    target = Math.min(target, Math.max(1.25, base * 0.78), 860 / w);
  }
  target = Math.max(1.0, Number(target.toFixed(2)));
  if (Math.abs((pixiApp.renderer.resolution || dpr) - target) > 0.04) {
    dpr = target;
    pixiApp.renderer.resize(w, h, target);
  }
}

function destroyModelSlot(slot: ModelSlot): void {
  const fastCtrl = slotFastRendererMap.get(slot);
  if (fastCtrl) {
    try {
      fastCtrl.dispose();
    } catch {
      // Ignore WebGL cleanup edge cases
    }
    slotFastRendererMap.delete(slot);
  }
  if (slot.model) {
    try {
      mainLayer?.removeChild(slot.model);
      // Never destroy shared PIXI.Assets or mobileCappedTexCache textures here — doing so poisons Assets.cache when revisiting Agency talents!
      if (typeof slot.model.destroy === 'function') slot.model.destroy();
    } catch {
      // Ignore Pixi/Cubism teardown edge cases
    }
    slot.model = null;
  }
  if (slot.pakCleanup) {
    try {
      slot.pakCleanup();
    } catch {
      // Ignore pak teardown edge cases
    }
    slot.pakCleanup = null;
  }
  slot.initParamOverrides = {};
  slot.applyOverridesNow = null;
  slot.ensureExpRegion = null;
  slot.talentId = '';
  slot.modelUrl = '';
  slot.resolvedExpressions = [];
  slot.expressionDefs.clear();
  slot.expressionWeights.clear();
  slot.expRegionMap.clear();
  slot.activeExpSet.clear();
  slot.lastToggledExpId = '';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function attachCubismHooks(targetModel: any, slot: ModelSlot, isMainModel: boolean): void {
  const internal = targetModel.internalModel;
  const core = internal?.coreModel;
  const rawModel = (typeof core?.getModel === 'function' ? core.getModel() : core?._model) as RawCubismModel | undefined;
  if (!rawModel?.parameters || !rawModel?.parts) return;

  const pIds = Array.from(rawModel.parameters.ids, String);
  const findParamIdx = (id: string) => pIds.indexOf(id);

  const restParamValues = new Float32Array(rawModel.parameters.defaultValues);
  const controlledExpIndices = new Set<number>();
  for (const params of slot.expressionDefs.values()) {
    for (const p of params) controlledExpIndices.add(p.idx);
  }

  const initParamTargets: Array<{ idx: number; value: number }> = [];
  for (const [paramId, paramVal] of Object.entries(slot.initParamOverrides)) {
    const idx = findParamIdx(paramId);
    if (idx >= 0 && Number.isFinite(paramVal)) {
      initParamTargets.push({ idx, value: paramVal });
    }
  }

  const breathIdx = findParamIdx('ParamBreath');
  const angleXIdx = findParamIdx('ParamAngleX');
  const angleYIdx = findParamIdx('ParamAngleY');
  const angleZIdx = findParamIdx('ParamAngleZ');
  const bodyXIdx = findParamIdx('ParamBodyAngleX');
  const mouthIdx = findParamIdx('ParamMouthOpenY');

  const localWeights = new Map<string, number>();
  for (const key of slot.expressionDefs.keys()) localWeights.set(key, 0);
  const phaseOffset = slot === secondarySlot ? 1.35 : 0.0;
  let lastOverrideTime = performance.now();
  let updatedInRaw = false;

  const applyOverrides = () => {
    const nowMs = performance.now();
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastOverrideTime) / 1000));
    lastOverrideTime = nowMs;
    const t = nowMs * 0.001 + phaseOffset;
    const vals = rawModel.parameters.values;

    for (const ov of initParamTargets) vals[ov.idx] = ov.value;

    for (const idx of controlledExpIndices) {
      vals[idx] = restParamValues[idx];
    }

    const blendRate = isMainModel ? 7.0 : 6.8;
    for (const [expId, params] of slot.expressionDefs.entries()) {
      const targetW = slot.activeExpSet.has(expId) ? 1.0 : 0.0;
      const prevW = localWeights.get(expId) ?? 0;
      const w = prevW + (targetW - prevW) * (1 - Math.exp(-dtSec * blendRate));
      localWeights.set(expId, w);
      if (isMainModel) slot.expressionWeights.set(expId, w);

      if (w > 0.002) {
        for (const p of params) {
          if (p.blend === 'Multiply') {
            vals[p.idx] *= 1 + (p.value - 1) * w;
          } else if (p.blend === 'Overwrite') {
            vals[p.idx] = vals[p.idx] + (p.value - vals[p.idx]) * w;
          } else {
            vals[p.idx] += p.value * w;
          }
        }
      }
    }

    if (breathIdx >= 0) vals[breathIdx] = Math.sin(t * 2.1) * 0.5 + 0.5;
    if (angleXIdx >= 0) vals[angleXIdx] = Math.sin(t * 1.1) * 4.0;
    if (angleYIdx >= 0) vals[angleYIdx] = Math.cos(t * 0.9) * 3.0 + (isMainModel ? liveWindPush * 5.0 : 0);
    if (angleZIdx >= 0) vals[angleZIdx] = Math.sin(t * 0.75) * 2.2 + (isMainModel ? liveWindPush * 2.5 : 0);
    if (bodyXIdx >= 0) vals[bodyXIdx] = Math.sin(t * 1.1 - 0.4) * 2.0;
    if (mouthIdx >= 0 && currentMouthOpen > 0.01) {
      vals[mouthIdx] = currentMouthOpen;
    }
  };

  const origRawUpdate = rawModel.update.bind(rawModel);
  rawModel.update = () => {
    updatedInRaw = true;
    applyOverrides();
    origRawUpdate();
    slotFastRendererMap.get(slot)?.markPoseDirty();
  };

  if (internal && typeof internal.update === 'function') {
    const origInternalUpdate = internal.update.bind(internal);
    internal.update = (dtMs: number, nowMs: number) => {
      if (!targetModel.visible) return;
      updatedInRaw = false;
      origInternalUpdate(dtMs, nowMs);
      if (!updatedInRaw) {
        applyOverrides();
        origRawUpdate();
        slotFastRendererMap.get(slot)?.markPoseDirty();
      }
    };
  }

  if (isMainModel) {
    slot.applyOverridesNow = () => {
      applyOverrides();
      origRawUpdate();
      slotFastRendererMap.get(slot)?.markPoseDirty();
    };
  }
  applyOverrides();
  origRawUpdate();
  slotFastRendererMap.get(slot)?.markPoseDirty();
}

async function loadSlotModel(slot: ModelSlot, talent: TalentProfile, token: number): Promise<void> {
  if (!pixiApp || !cubismModuleRef) return;

  destroyModelSlot(slot);

  const lockMobileTex = isPortrait || isLowPowerDevice;
  const useCompactPak = isPortrait || isLowPowerDevice || isUltraLowEndMobile;
  const rawPakCandidate =
    (useCompactPak && talent.mobilePakUrl) ||
    talent.pakUrl ||
    (/\.pak($|\?)/i.test(talent.modelUrl) ? talent.modelUrl : '');
  const selectedPakUrl = rawPakCandidate ? encodeAssetPath(rawPakCandidate) : '';
  const safeUrl = selectedPakUrl || encodeAssetPath(talent.modelUrl);
  const baseDir = safeUrl.slice(0, safeUrl.lastIndexOf('/') + 1);
  const overrideMap = new Map(talent.expressions.map((e) => [e.id.toLowerCase(), e]));

  let expList: ResolvedExpression[] = talent.expressions
    .filter((e) => e.category !== 'hidden')
    .map((e, i) => ({
      id: e.id,
      label: e.label ? e.label.toUpperCase() : resolveCleanExpressionLabel(e.id, talent.expressions, i),
      fileUrl: e.file || `expressions/${e.id}.exp3.json`,
      category: e.category
    }));

  // Start extracting the talent's signature colors IMMEDIATELY from the tiny (~15-50KB) icon thumbnail
  // BEFORE downloading the multi-MB Live2D bundle so slow WiFi never waits for the model to show its palette!
  const earlyIconUrl = encodeAssetPath(talent.iconUrl);
  const earlyColorPromise = earlyIconUrl
    ? extractModelSignatureColors(earlyIconUrl, '#f2f0ec', '#9aa0b4').then(([cA, cB]) => {
        if (token === loadSessionToken) {
          slot.autoAccentA = cA;
          slot.autoAccentB = cB;
          syncStageZeroAccent();
        }
        return [cA, cB] as [string, string];
      })
    : null;

  let mountedPak: MountedPakModel | null = null;
  let primaryTexUrl = '';

  const mergeModel3Expressions = (m3Exps: Array<{ Name: string; File: string }>) => {
    if (m3Exps.length === 0) return;
    const merged = new Map<string, ResolvedExpression>();
    m3Exps.forEach((entry, idx) => {
      const cleanId = entry.Name.replace(/\.exp3\.json$/i, '');
      const ov = overrideMap.get(cleanId.toLowerCase());
      if (ov?.category === 'hidden') return;
      merged.set(cleanId.toLowerCase(), {
        id: cleanId,
        label: ov?.label
          ? ov.label.toUpperCase()
          : resolveCleanExpressionLabel(cleanId, talent.expressions, idx),
        fileUrl: entry.File.replace(/\\/g, '/'),
        category: ov?.category
      });
    });
    for (const extra of expList) {
      if (!merged.has(extra.id.toLowerCase()) && extra.fileUrl) {
        merged.set(extra.id.toLowerCase(), extra);
      }
    }
    expList = Array.from(merged.values());
  };

  if (selectedPakUrl) {
    mountedPak = await mountPakForSlot(selectedPakUrl, cubismModuleRef);
    if (token !== loadSessionToken) {
      mountedPak.cleanup();
      return;
    }
    primaryTexUrl = mountedPak.primaryTexBlobUrl;
    mergeModel3Expressions(mountedPak.model3Json.FileReferences?.Expressions ?? []);
  } else {
    try {
      const m3Res = await fetch(safeUrl);
      if (m3Res.ok) {
        const m3Json = (await m3Res.json()) as {
          FileReferences?: {
            Textures?: string[];
            Expressions?: Array<{ Name: string; File: string }>;
          };
        };
        const firstTex = m3Json.FileReferences?.Textures?.[0];
        if (firstTex) {
          const cleanTex = firstTex.replace(/\\/g, '/');
          primaryTexUrl =
            cleanTex.startsWith('http') || cleanTex.startsWith('/')
              ? encodeAssetPath(cleanTex)
              : `${baseDir}${encodeAssetPath(cleanTex)}`;
        }
        mergeModel3Expressions(m3Json.FileReferences?.Expressions ?? []);
      }
    } catch {
      // Fallback to manifest/configured expressions
    }
  }

  if (token !== loadSessionToken) {
    mountedPak?.cleanup();
    return;
  }

  // Single-pass clipping mask atlas + hardware WebGL mipmaps + anisotropic filtering (applied below)
  const modelSource = mountedPak ? mountedPak.settings : safeUrl;
  const model = await cubismModuleRef.Live2DModel.from(modelSource, {
    autoUpdate: false, // Always lock-stepped to browser VSync inside tick() right before pixiApp.render() (zero dual-rAF judder!)
    autoFocus: false,
    autoHitTest: false,
    useHighPrecisionMask: false,
    textureOptions: { lod: 'single-auto' }
  });

  // Measure exact rig geometry complexity (drawables, vertices, masks) so ultra-heavy 10MB rigs (e.g. Witch) stay 60fps on phones!
  let isHeavyRig = false;
  try {
    const cCore = model?.internalModel?.coreModel;
    const cRaw = (typeof cCore?.getModel === 'function' ? cCore.getModel() : cCore?._model) as RawCubismModel | undefined;
    const cDr = cRaw?.drawables;
    if (cDr && cDr.count > 0) {
      let totalVerts = 0;
      let maskedDrawables = 0;
      const maskCounts = (cDr as { maskCounts?: Int32Array }).maskCounts;
      for (let i = 0; i < cDr.count; i++) {
        totalVerts += cDr.vertexCounts?.[i] ?? 0;
        if (maskCounts && maskCounts[i] > 0) maskedDrawables++;
      }
      isHeavyRig = cDr.count >= 420 || totalVerts >= 38000 || maskedDrawables >= 65;
    }
  } catch {
    isHeavyRig = false;
  }
  slotHeavyRigMap.set(slot, isHeavyRig);

  if (model?.internalModel?.renderer) {
    if (typeof model.internalModel.renderer.setClippingMaskBufferSize === 'function') {
      try {
        const ultraLowEnd = isUltraLowEndMobile;
        const mQual = SITE_CONFIG.mobile?.quality ?? 'auto';
        const maskSize = !lockMobileTex
          ? 1024
          : mQual === 'saver'
          ? 512
          : mQual === 'balanced'
          ? 768
          : mQual === 'high'
          ? 1024
          : ultraLowEnd
          ? 768
          : 1024;
        model.internalModel.renderer.setClippingMaskBufferSize(maskSize);
      } catch {
        // Ignore if model uses no clipping masks
      }
    }
    if (typeof model.internalModel.renderer.setAnisotropy === 'function') {
      try {
        model.internalModel.renderer.setAnisotropy(Math.min(4, maxAniso || 4));
      } catch {
        // Ignore if WebGL anisotropy extension is unavailable
      }
    }
  }

  // Install zero-loss batched highp WebGL renderer (fixes Adreno FP16 UV blur, 1400x bufferData stalls, & adds frustum culling!)
  const fastCtrl = attachFastCubismRenderer(model);
  slotFastRendererMap.set(slot, fastCtrl);

  // Enable true hardware WebGL mipmaps + trilinear filtering + 4x anisotropy on EVERY Live2D texture (fixes blurry/shimmering phone lineart!)
  if (Array.isArray(model.textures)) {
    const targetAniso = Math.min(4, maxAniso || 4);
    for (const tex of model.textures as Array<Texture | undefined>) {
      const src = tex?.source;
      if (!src) continue;
      src.autoGenerateMipmaps = true;
      if (src.style) {
        src.style.scaleMode = 'linear';
        src.style.mipmapFilter = 'linear';
        src.style.maxAnisotropy = targetAniso;
      }
      if (typeof src.updateMipmaps === 'function') src.updateMipmaps();
      src.update();
    }
  }

  if (token !== loadSessionToken) {
    if (typeof model.destroy === 'function') model.destroy();
    mountedPak?.cleanup();
    return;
  }

  // Fallback runtime texture cap (only triggers if a non-packed or oversized texture exceeds the tier cap;
  // pre-baked mobile _m.pak bundles already ship 1536px WebP so zero client-side resize RAM spike occurs!).
  if (lockMobileTex && Array.isArray(model.textures)) {
    const maxMobileTex = isUltraLowEndMobile ? 1536 : 2048;
    for (let ti = 0; ti < model.textures.length; ti++) {
      const origTex = model.textures[ti] as Texture | undefined;
      const src = origTex?.source;
      const pw = src?.pixelWidth ?? 0;
      const ph = src?.pixelHeight ?? 0;
      const maxDim = Math.max(pw, ph);
      if (!origTex || !src || maxDim <= maxMobileTex || !src.resource) continue;

      const texKey = mountedPak ? `${talent.id}:m:${ti}` : String(origTex.label || src.label || `${talent.id}:${ti}`);
      const cachedCap = mobileCappedTexCache.get(texKey);
      if (cachedCap && !cachedCap.destroyed) {
        model.textures[ti] = cachedCap;
        continue;
      }

      const ratio = maxMobileTex / maxDim;
      const tw = Math.max(64, Math.round(pw * ratio));
      const th = Math.max(64, Math.round(ph * ratio));
      try {
        let cappedTex: Texture | null = null;
        if (typeof createImageBitmap === 'function') {
          try {
            const bmp = await createImageBitmap(src.resource as ImageBitmapSource, {
              resizeWidth: tw,
              resizeHeight: th,
              resizeQuality: 'high'
            });
            cappedTex = new Texture({
              label: texKey,
              source: new ImageSource({
                resource: bmp,
                alphaMode: src.alphaMode,
                scaleMode: 'linear',
                autoGenerateMipmaps: true
              })
            });
          } catch {
            cappedTex = null;
          }
        }
        if (!cappedTex) {
          const c = document.createElement('canvas');
          c.width = tw;
          c.height = th;
          const ctx2d = c.getContext('2d');
          if (ctx2d) {
            ctx2d.imageSmoothingEnabled = true;
            ctx2d.drawImage(src.resource as CanvasImageSource, 0, 0, pw, ph, 0, 0, tw, th);
            cappedTex = new Texture({
              label: texKey,
              source: new CanvasSource({
                resource: c,
                width: tw,
                height: th,
                resolution: 1,
                alphaMode: src.alphaMode,
                scaleMode: 'linear',
                autoGenerateMipmaps: true
              })
            });
          }
        }
        if (cappedTex) {
          mobileCappedTexCache.set(texKey, cappedTex);
          model.textures[ti] = cappedTex;
          if (!mountedPak && (texKey.startsWith('/') || texKey.startsWith('http'))) {
            void Assets.unload(texKey).catch(() => undefined);
          }
        }
      } catch {
        // Keep original texture if browser disallows bitmap resize
      }
    }
  }

  if (token !== loadSessionToken) {
    if (typeof model.destroy === 'function') model.destroy();
    mountedPak?.cleanup();
    return;
  }

  model.visible = false;
  model.anchor.set(0.5, 0.20);
  model.filters = [];
  (mainLayer ?? pixiApp.stage).addChild(model);

  slot.talentId = talent.id;
  slot.modelUrl = safeUrl;
  slot.model = model;
  slot.pakCleanup = mountedPak ? mountedPak.cleanup : null;
  slot.initParamOverrides = talent.initParams ? { ...talent.initParams } : {};
  slot.resolvedExpressions = expList;

  try {
    void model.motion('Idle', 0);
  } catch {
    // Procedural idle motion handles breathing & sway
  }

  const internalMain = model.internalModel;
  const coreMain = internalMain?.coreModel;
  const rawMain = (typeof coreMain?.getModel === 'function' ? coreMain.getModel() : coreMain?._model) as RawCubismModel | undefined;

  if (rawMain?.parameters) {
    const pIds = Array.from(rawMain.parameters.ids, String);
    await Promise.all(
      expList.map(async (exp) => {
        slot.expressionWeights.set(exp.id, 0);
        try {
          let ej: { Parameters?: Array<{ Id: string; Value: number; Blend?: string }> } | null = null;
          if (mountedPak) {
            ej = mountedPak.readJson<{ Parameters?: Array<{ Id: string; Value: number; Blend?: string }> }>(exp.fileUrl);
          } else {
            const expPath =
              exp.fileUrl.startsWith('http') || exp.fileUrl.startsWith('/')
                ? encodeAssetPath(exp.fileUrl)
                : `${baseDir}${encodeAssetPath(exp.fileUrl)}`;
            const er = await fetch(expPath);
            if (!er.ok) return;
            ej = (await er.json()) as { Parameters?: Array<{ Id: string; Value: number; Blend?: string }> };
          }
          if (!ej) return;
          const list: ParsedExpParam[] = [];
          for (const p of ej.Parameters ?? []) {
            const idx = pIds.indexOf(p.Id);
            if (idx >= 0) {
              list.push({ idx, value: p.Value, blend: p.Blend ?? 'Add' });
            }
          }
          slot.expressionDefs.set(exp.id, list);
        } catch {
          // Ignore missing exp file
        }
      })
    );
  }

  // Drop multi-MB uncompressed .moc3 / .webp / .exp3 slices immediately so JS heap stays lean
  mountedPak?.releaseHeavyBuffers();

  if (token !== loadSessionToken) return;

  // Reuse the early 15KB icon color extraction (already resolved during model download!), or fallback cleanly
  const [autoA, autoB] = earlyColorPromise
    ? await earlyColorPromise
    : await extractModelSignatureColors(
        primaryTexUrl,
        '#f2f0ec',
        '#9aa0b4'
      );
  if (token !== loadSessionToken) return;
  slot.autoAccentA = autoA;
  slot.autoAccentB = autoB;

  // Measure baseline slot metrics + build a zero-GC lazy expression-region resolver BEFORE wrapping rawMain.update()
  measureSlotMetrics(slot, talent);
  const mw = slot.origWidth;
  const mh = slot.origHeight;
  const faceFallbackCy = (slot.headTopFrac + slot.bodySpanFrac * 0.18 - 0.20) * mh;
  const minSafeCy = (slot.headTopFrac - 0.02 - 0.20) * mh;
  const maxSafeCy = (Math.min(slot.feetBotFrac, slot.headTopFrac + slot.bodySpanFrac * 0.92) - 0.20) * mh;

  const ci = rawMain?.canvasinfo;
  const dr = rawMain?.drawables;
  const cw = ci?.CanvasWidth ?? ci?.canvasWidth ?? 0;
  const ch = ci?.CanvasHeight ?? ci?.canvasHeight ?? 0;
  const ppu = ci?.PixelsPerUnit ?? ci?.pixelsPerUnit ?? 0;
  const origRawUpdateForProbe = rawMain ? rawMain.update.bind(rawMain) : null;

  if (rawMain && origRawUpdateForProbe && dr && cw > 0 && ch > 0 && ppu > 0) {
    const restVals = new Float32Array(rawMain.parameters.defaultValues);
    const savedVals = new Float32Array(rawMain.parameters.values.length);
    const scaleX = mw / cw;
    const scaleY = mh / ch;

    const fillDrawableSummary = (
      ops: Float32Array,
      x0: Float32Array,
      x1: Float32Array,
      y0: Float32Array,
      y1: Float32Array
    ) => {
      for (let i = 0; i < dr.count; i++) {
        ops[i] = dr.opacities[i] ?? 0;
        const vc = dr.vertexCounts[i] ?? 0;
        const vp = dr.vertexPositions[i];
        if (!vp || vc <= 0) {
          x0[i] = 0;
          x1[i] = 0;
          y0[i] = 0;
          y1[i] = 0;
          continue;
        }
        let lxMin = 1e9;
        let lxMax = -1e9;
        let lyMin = 1e9;
        let lyMax = -1e9;
        const vStep = vc > 48 ? 6 : 2;
        for (let v = 0; v < vc * 2; v += vStep) {
          const px = (cw * 0.5 + vp[v] * ppu) * scaleX - mw * 0.5;
          const py = (ch * 0.5 - vp[v + 1] * ppu) * scaleY - mh * 0.20;
          if (px < lxMin) lxMin = px;
          if (px > lxMax) lxMax = px;
          if (py < lyMin) lyMin = py;
          if (py > lyMax) lyMax = py;
        }
        x0[i] = lxMin;
        x1[i] = lxMax;
        y0[i] = lyMin;
        y1[i] = lyMax;
      }
    };

    rawMain.parameters.values.set(restVals);
    origRawUpdateForProbe();

    const restOps = new Float32Array(dr.count);
    const restX0 = new Float32Array(dr.count);
    const restX1 = new Float32Array(dr.count);
    const restY0 = new Float32Array(dr.count);
    const restY1 = new Float32Array(dr.count);
    fillDrawableSummary(restOps, restX0, restX1, restY0, restY1);

    // Pre-allocated scratch buffers so lazy per-expression region probes allocate ZERO typed arrays!
    const afterOps = new Float32Array(dr.count);
    const afterX0 = new Float32Array(dr.count);
    const afterX1 = new Float32Array(dr.count);
    const afterY0 = new Float32Array(dr.count);
    const afterY1 = new Float32Array(dr.count);
    const minVals = rawMain.parameters.minimumValues;
    const maxVals = rawMain.parameters.maximumValues;

    const computeSingleExpRegion = (expId: string): ExpRegion => {
      const cached = slot.expRegionMap.get(expId);
      if (cached) return cached;

      const params = slot.expressionDefs.get(expId);
      if (params && params.length > 0) {
        savedVals.set(rawMain.parameters.values);
        rawMain.parameters.values.set(restVals);
        for (const p of params) {
          let nextVal = rawMain.parameters.values[p.idx];
          if (p.blend === 'Multiply') nextVal *= p.value;
          else if (p.blend === 'Overwrite') nextVal = p.value;
          else nextVal += p.value;
          rawMain.parameters.values[p.idx] = THREE.MathUtils.clamp(
            nextVal,
            minVals[p.idx] ?? -1e6,
            maxVals[p.idx] ?? 1e6
          );
        }
        origRawUpdateForProbe();
        fillDrawableSummary(afterOps, afterX0, afterX1, afterY0, afterY1);
        rawMain.parameters.values.set(savedVals);
        if (slot.applyOverridesNow) {
          slot.applyOverridesNow();
        } else {
          origRawUpdateForProbe();
        }

        const collectRegion = (opacityOnly: boolean) => {
          let wSum = 0;
          let wCx = 0;
          let wCy = 0;
          let bMinX = 1e9;
          let bMaxX = -1e9;
          let bMinY = 1e9;
          let bMaxY = -1e9;

          for (let i = 0; i < dr.count; i++) {
            const opDiff = Math.abs(afterOps[i] - restOps[i]);
            const visibleEither = Math.max(afterOps[i], restOps[i]) > 0.08;
            const boxDelta = visibleEither
              ? (Math.abs(afterX0[i] - restX0[i]) +
                  Math.abs(afterX1[i] - restX1[i]) +
                  Math.abs(afterY0[i] - restY0[i]) +
                  Math.abs(afterY1[i] - restY1[i])) /
                mh
              : 0;

            const hit = opacityOnly ? opDiff > 0.05 : boxDelta > 0.0035;
            if (!hit) continue;

            const useAfter = afterOps[i] >= restOps[i];
            const dX0 = useAfter ? afterX0[i] : restX0[i];
            const dX1 = useAfter ? afterX1[i] : restX1[i];
            const dY0 = useAfter ? afterY0[i] : restY0[i];
            const dY1 = useAfter ? afterY1[i] : restY1[i];
            const dW = Math.max(1, dX1 - dX0);
            const dH = Math.max(1, dY1 - dY0);
            if (dW > mw * 0.90 && dH > mh * 0.90) continue;

            const wt = opacityOnly ? opDiff * (0.4 + Math.min(2.0, (dW * dH) / (mw * mh * 0.04))) : boxDelta * 25.0;
            wSum += wt;
            wCx += ((dX0 + dX1) * 0.5) * wt;
            wCy += ((dY0 + dY1) * 0.5) * wt;
            if (dX0 < bMinX) bMinX = dX0;
            if (dX1 > bMaxX) bMaxX = dX1;
            if (dY0 < bMinY) bMinY = dY0;
            if (dY1 > bMaxY) bMaxY = dY1;
          }
          return { wSum, wCx, wCy, bMinX, bMaxX, bMinY, bMaxY };
        };

        let found = collectRegion(true);
        if (found.wSum <= 0.01) found = collectRegion(false);

        if (found.wSum > 0.01 && found.bMaxY > found.bMinY) {
          const rawCx = THREE.MathUtils.clamp(found.wCx / found.wSum, -mw * 0.24, mw * 0.24);
          const rawCy = THREE.MathUtils.clamp(found.wCy / found.wSum, minSafeCy, maxSafeCy);
          const span = THREE.MathUtils.clamp(
            Math.max(found.bMaxX - found.bMinX, found.bMaxY - found.bMinY) * 1.38,
            mh * 0.21,
            mh * 0.46
          );
          const reg: ExpRegion = {
            lx0: rawCx - span * 0.5,
            ly0: rawCy - span * 0.5,
            lx1: rawCx + span * 0.5,
            ly1: rawCy + span * 0.5,
            cxLocal: rawCx,
            cyLocal: rawCy,
            spanLocal: span,
            area: span * span
          };
          slot.expRegionMap.set(expId, reg);
          return reg;
        }
      }

      const span = mh * 0.25;
      const fallbackReg: ExpRegion = {
        lx0: -span * 0.5,
        ly0: faceFallbackCy - span * 0.5,
        lx1: span * 0.5,
        ly1: faceFallbackCy + span * 0.5,
        cxLocal: 0,
        cyLocal: faceFallbackCy,
        spanLocal: span,
        area: span * span
      };
      slot.expRegionMap.set(expId, fallbackReg);
      return fallbackReg;
    };

    slot.ensureExpRegion = computeSingleExpRegion;

    // On desktop, pre-populate regions; on phones/low-power, resolve lazily in <0.6ms on first tap so summon never stalls!
    if (!lockMobileTex) {
      for (const exp of expList) {
        computeSingleExpRegion(exp.id);
      }
      rawMain.parameters.values.set(restVals);
      origRawUpdateForProbe();
    }
  }

  attachCubismHooks(model, slot, true);
  measureSlotMetrics(slot, talent);
  fitSlotScale(slot);
  mobilePerfTier = 0;
  mobileFpsLowAccum = 0;
  syncActiveLive2dResolution();
}

async function mountModelsForCurrentMode(): Promise<void> {
  if (!pixiApp || !cubismModuleRef) return;
  const token = ++loadSessionToken;

  unloadCloseupModel();
  live2dCanvas.style.opacity = '0';

  if (isHubView()) {
    // Preload the active Agency roster talent quietly; start uDissolve = 0 so zero 1-frame static flash occurs
    destroyModelSlot(secondarySlot);
    if (activeTalent) {
      if (primarySlot.talentId !== activeTalent.id || !primarySlot.model) {
        try {
          await loadSlotModel(primarySlot, activeTalent, token);
        } catch (err) {
          console.warn('[Live2D] Agency talent load failed:', activeTalent.id, err);
        }
      }
    }
    if (token !== loadSessionToken) return;
    const cuHub = showcaseFilter.resources.charUniforms.uniforms as { uDissolve: number };
    cuHub.uDissolve = 0.0;
    const onHubTalentStage = targetStage === 1;
    if (primarySlot.model) {
      primarySlot.applyOverridesNow?.();
      primarySlot.model.visible = onHubTalentStage;
      if (onHubTalentStage && isPortrait) {
        const W = window.innerWidth;
        const H = window.innerHeight;
        const pAspect = W / Math.max(1, H);
        const wideDamp = primarySlot.widthAspect > 1.02 ? Math.max(0.82, 1.02 / primarySlot.widthAspect) : 1.0;
        const agZoom = (pAspect > 0.62 ? 1.24 : pAspect > 0.50 ? 1.32 : 1.42) * wideDamp;
        primarySlot.model.position.set(W * 0.5, H * 0.22);
        primarySlot.model.scale.set(primarySlot.baseScale * agZoom);
      }
    }
    if (mainLayer) mainLayer.visible = onHubTalentStage;
    lastAgLive2dShown = onHubTalentStage;
    live2dCanvas.style.display = onHubTalentStage ? 'block' : 'none';
    syncStageZeroAccent();
    fitAllLoadedSlots();
    if (onHubTalentStage) {
      pixiApp.render();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (token !== loadSessionToken) return;
      lastTime = performance.now();
    }
    talentSummonClock = 0;
    live2dCanvas.style.opacity = onHubTalentStage ? '1' : '0';
    return;
  }

  live2dCanvas.style.display = 'block';
  if (mainLayer) mainLayer.visible = true;

  if (activeMode === 'duo') {
    const [pA, pB] = getDuoPartners();
    if (isPortrait && SITE_CONFIG.mobile?.duoFastLoad !== false) {
      // On phones/slow WiFi, load Partner 1 first for ~2x faster first paint, then stream Partner 2 quietly in background
      await loadSlotModel(primarySlot, pA, token);
      if (token !== loadSessionToken) return;
      void loadSlotModel(secondarySlot, pB, token)
        .then(() => {
          if (token !== loadSessionToken || !secondarySlot.model) return;
          secondarySlot.model.visible = true;
          secondarySlot.model.alpha = 1;
          fitSlotScale(secondarySlot);
        })
        .catch(() => undefined);
    } else {
      await Promise.all([loadSlotModel(primarySlot, pA, token), loadSlotModel(secondarySlot, pB, token)]);
    }
  } else {
    destroyModelSlot(secondarySlot);
    if (primarySlot.talentId !== activeTalent.id || !primarySlot.model) {
      await loadSlotModel(primarySlot, activeTalent, token);
    }
  }

  if (token !== loadSessionToken) return;

  if (activeMode === 'duo') {
    // Both partners start visible for the twin-flank cinematic Duo intro
    if (primarySlot.model) {
      primarySlot.model.visible = true;
      primarySlot.model.alpha = 1;
    }
    if (secondarySlot.model) {
      secondarySlot.model.visible = true;
      secondarySlot.model.alpha = 1;
    }
  } else {
    if (primarySlot.model) {
      primarySlot.model.visible = true;
      primarySlot.model.alpha = 1;
    }
    if (secondarySlot.model) secondarySlot.model.visible = false;
  }

  syncStageZeroAccent();
  const cuBoot = showcaseFilter.resources.charUniforms.uniforms as { uDissolve: number };
  cuBoot.uDissolve = 0.0;
  fitAllLoadedSlots();

  // Pre-warm Cubism WebGL shaders, ClippingManager FBOs, and UNPACK_FLIP_Y_WEBGL texture uploads
  // while live2dCanvas is still opacity:0, then wait 1 frame so summon starts on an idle GPU at 60-120fps!
  if (primarySlot.model?.visible) {
    primarySlot.model.position.set(window.innerWidth * 0.5, window.innerHeight * 0.22);
    primarySlot.model.scale.set(primarySlot.baseScale * (isPortrait ? 1.36 : 2.0));
  }
  pixiApp.render();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  if (token !== loadSessionToken) return;

  lastTime = performance.now();
  talentSummonClock = 0;
  heroCycleClock = 0;
  live2dCanvas.style.opacity = '1';
  if (!isPortrait) s1PanelLayer.redraw();
}

function buildSynthesizedTalent(entry: ManifestModelEntry, idx: number): TalentProfile {
  const base = SITE_CONFIG.agency.talents[idx % SITE_CONFIG.agency.talents.length];
  const rawName = (entry.name || entry.folder || entry.id || `TALENT ${idx + 1}`).trim();
  const cleanTokens = rawName.replace(/[^A-Za-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const firstName = (cleanTokens[0] || `TALENT`).toUpperCase();
  const lastName = (cleanTokens[1] || String.fromCharCode(65 + (idx % 26))).toUpperCase();
  const pakUrl = entry.pakUrl ? encodeAssetPath(entry.pakUrl) : undefined;
  const mobilePakUrl = entry.mobilePakUrl ? encodeAssetPath(entry.mobilePakUrl) : undefined;
  const modelUrl = pakUrl || encodeAssetPath(entry.modelUrl || entry.model3Url || base.modelUrl);
  const iconUrl = encodeAssetPath(entry.iconUrl || '');

  return {
    ...base,
    id: (entry.id || rawName).toLowerCase().replace(/\s+/g, '-'),
    folderMatch: (entry.folder || entry.name || '').toLowerCase(),
    modelUrl,
    pakUrl,
    mobilePakUrl,
    iconUrl,
    firstName,
    lastName,
    expressions: (entry.expressions ?? []).map((exp, eIdx) => {
      const rawId = typeof exp === 'string' ? exp : exp.id || exp.name || exp.Name || `expr_${eIdx}`;
      const cleanId = rawId.replace(/\.exp3\.json$/i, '');
      return { id: cleanId, label: resolveCleanExpressionLabel(cleanId, undefined, eIdx) };
    })
  };
}

async function syncModelsFromManifest(preloadedCatalog?: PakCatalog | null): Promise<void> {
  try {
    let entries: ManifestModelEntry[] = [];
    const catalog = preloadedCatalog !== undefined ? preloadedCatalog : await fetchPakCatalog('/paks/catalog.pak');
    if (catalog && catalog.models.length > 0) {
      entries = catalog.models;
      catalogAgencyArtUrls = Array.isArray(catalog.agencyArt) ? catalog.agencyArt : [];
    } else if (import.meta.env.DEV) {
      const res = await fetch('/models-manifest.json');
      if (res.ok) {
        const raw = (await res.json()) as ManifestModelEntry[] | { models?: ManifestModelEntry[] };
        entries = Array.isArray(raw) ? raw : Array.isArray(raw.models) ? raw.models : [];
      }
    }
    if (entries.length === 0) return;

    const templates = SITE_CONFIG.agency.talents.map((t) => ({ ...t }));
    const usedEntryIdx = new Set<number>();
    const merged: TalentProfile[] = [];

    // Respect the exact order configured in SITE_CONFIG / site-data.json first
    templates.forEach((tpl) => {
      const entryIdx = entries.findIndex((entry, idx) => {
        if (usedEntryIdx.has(idx)) return false;
        const haystack = `${entry.id ?? ''} ${entry.folder ?? ''} ${entry.name ?? ''} ${entry.modelUrl ?? ''} ${entry.model3Url ?? ''}`.toLowerCase();
        if (entry.id && entry.id.toLowerCase() === tpl.id.toLowerCase()) return true;
        if (tpl.folderMatch && haystack.includes(tpl.folderMatch.toLowerCase())) return true;
        return false;
      });
      if (entryIdx < 0) return;
      usedEntryIdx.add(entryIdx);
      const entry = entries[entryIdx];
      const pakUrl = entry.pakUrl ? encodeAssetPath(entry.pakUrl) : tpl.pakUrl;
      const mobilePakUrl = entry.mobilePakUrl ? encodeAssetPath(entry.mobilePakUrl) : tpl.mobilePakUrl;
      const rawModelUrl = entry.pakUrl || entry.modelUrl || entry.model3Url || '';
      const rawIconUrl = typeof entry.iconUrl === 'string' ? entry.iconUrl : '';
      const ovById = new Map(tpl.expressions.map((o) => [o.id.toLowerCase(), o]));
      const manifestExps =
        Array.isArray(entry.expressions) && entry.expressions.length > 0
          ? entry.expressions.map((ex, i) => {
              const rId = typeof ex === 'string' ? ex : ex.id || ex.name || ex.Name || `expr_${i}`;
              const cleanId = rId.replace(/\.exp3\.json$/i, '');
              const rFile = typeof ex === 'string' ? undefined : ex.file || ex.File;
              const ov = ovById.get(cleanId.toLowerCase());
              return {
                id: cleanId,
                label: ov?.label
                  ? ov.label.toUpperCase()
                  : resolveCleanExpressionLabel(cleanId, tpl.expressions, i),
                category: ov?.category,
                file: rFile || ov?.file
              };
            })
          : tpl.expressions;

      merged.push({
        ...tpl,
        modelUrl: encodeAssetPath(rawModelUrl || tpl.modelUrl),
        pakUrl,
        mobilePakUrl,
        iconUrl: encodeAssetPath(rawIconUrl || tpl.iconUrl),
        expressions: manifestExps
      });
    });

    // Append any newly dropped folders not yet listed in config
    entries.forEach((entry, eIdx) => {
      if (usedEntryIdx.has(eIdx)) return;
      merged.push(buildSynthesizedTalent(entry, merged.length));
    });

    const hiddenSet = new Set(SITE_CONFIG.agency.hiddenModelIds ?? []);
    const visibleMerged = merged.filter((t) => !hiddenSet.has(t.id));
    const finalRoster = visibleMerged.length > 0 ? visibleMerged : merged;

    if (finalRoster.length > 0) {
      resolvedTalents = finalRoster;
      activeTalentIdx = 0;
      activeTalent = resolvedTalents[0];
      loadedSchedule = [...activeTalent.schedule];
      rebuildAgencyRosterStrip();
      rebuildDuoSwitcher();
      syncAgencyEchoTextures();
      hubOverviewLayer.redraw();
      hubTalentsInfoLayer.redraw();
      layoutMargins();
    }
  } catch {
    // Fallback gracefully to SITE_CONFIG defaults
  }
}

async function loadRuntimeSiteData(): Promise<void> {
  try {
    const res = await fetch('/site-data.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const ext = (await res.json()) as Partial<SiteConfig>;

    if (ext.mode) SITE_CONFIG.mode = ext.mode;
    if (typeof ext.showModePreviewToggle === 'boolean') {
      SITE_CONFIG.showModePreviewToggle = ext.showModePreviewToggle;
    }
    if (ext.phase) SITE_CONFIG.phase = ext.phase;
    if (typeof ext.showPhasePreviewToggle === 'boolean') {
      SITE_CONFIG.showPhasePreviewToggle = ext.showPhasePreviewToggle;
    }
    if (ext.debutTimestamp) SITE_CONFIG.debutTimestamp = ext.debutTimestamp;
    if (ext.materialTheme) SITE_CONFIG.materialTheme = ext.materialTheme;
    if (ext.customColors) SITE_CONFIG.customColors = { ...SITE_CONFIG.customColors, ...ext.customColors };
    if (ext.mobile && typeof ext.mobile === 'object') {
      SITE_CONFIG.mobile = { ...(SITE_CONFIG.mobile ?? {}), ...ext.mobile };
    }
    if (ext.talent) {
      SITE_CONFIG.talent = {
        ...SITE_CONFIG.talent,
        ...ext.talent,
        affiliation: {
          ...SITE_CONFIG.talent.affiliation,
          ...(ext.talent.affiliation ?? {})
        }
      };
    }
    if (ext.creator) {
      SITE_CONFIG.creator = { ...SITE_CONFIG.creator, ...ext.creator };
      if (/^HIRE ON CONTRA$/i.test(SITE_CONFIG.creator.commissionLabel || '')) {
        SITE_CONFIG.creator.commissionLabel = 'COMMISSION ON CONTRA';
      }
    }
    if (ext.duo) {
      SITE_CONFIG.duo = { ...SITE_CONFIG.duo, ...ext.duo };
      if (/SYNCHRONIZED STAGE|SPOTLIGHT STAGE/i.test(SITE_CONFIG.duo.unitTitle || '')) {
        SITE_CONFIG.duo.unitTitle = 'OFFICIAL DUO';
      }
    }
    if (ext.agency) {
      SITE_CONFIG.agency = {
        ...SITE_CONFIG.agency,
        ...ext.agency,
        introSummary:
          Array.isArray(ext.agency.introSummary) && ext.agency.introSummary.length > 0
            ? ext.agency.introSummary
            : SITE_CONFIG.agency.introSummary,
        pillars:
          Array.isArray(ext.agency.pillars) && ext.agency.pillars.length > 0
            ? ext.agency.pillars
            : SITE_CONFIG.agency.pillars,
        overviewSpecs:
          Array.isArray(ext.agency.overviewSpecs) && ext.agency.overviewSpecs.length > 0
            ? ext.agency.overviewSpecs
            : SITE_CONFIG.agency.overviewSpecs,
        news:
          Array.isArray(ext.agency.news) && ext.agency.news.length > 0
            ? ext.agency.news
            : SITE_CONFIG.agency.news,
        inquiries:
          Array.isArray(ext.agency.inquiries) && ext.agency.inquiries.length > 0
            ? ext.agency.inquiries
            : SITE_CONFIG.agency.inquiries,
        officialLinks:
          Array.isArray(ext.agency.officialLinks) && ext.agency.officialLinks.length > 0
            ? ext.agency.officialLinks
            : SITE_CONFIG.agency.officialLinks,
        talents:
          Array.isArray(ext.agency.talents) && ext.agency.talents.length > 0
            ? ext.agency.talents
            : SITE_CONFIG.agency.talents
      };
    }

    // Parse optional tier/phase links: supports #solo, #duo, #agency (and #solo-predebut, ?mode=solo, ?phase=live)
    const parseUrlRouteOverrides = (): { mode: SiteMode | null; phase: ResolvedPhase | null; echoes: string | null; hasHashMode: boolean } => {
      const urlParams = new URLSearchParams(window.location.search);
      const rawHash = (window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
      let hashMode: SiteMode | null = null;
      let hashPhase: ResolvedPhase | null = null;
      if (rawHash) {
        const hashParams = rawHash.includes('=') ? new URLSearchParams(rawHash) : null;
        const hm = (hashParams?.get('mode') || '').trim().toLowerCase();
        const hp = (hashParams?.get('phase') || '').trim().toLowerCase();
        if (hm === 'solo' || hm === 'duo' || hm === 'agency') hashMode = hm;
        if (hp === 'live' || hp === 'predebut') hashPhase = hp;
        if (!hashMode) {
          const tokens = rawHash.split(/[-/_&]+/).filter(Boolean);
          for (const tk of tokens) {
            if (!hashMode && (tk === 'solo' || tk === 'duo' || tk === 'agency')) hashMode = tk;
            else if (!hashPhase && (tk === 'live' || tk === 'predebut')) hashPhase = tk;
          }
        }
      }
      const qpMode = (urlParams.get('mode') || '').trim().toLowerCase();
      const qpPhase = (urlParams.get('phase') || '').trim().toLowerCase();
      const mode: SiteMode | null =
        hashMode ?? (qpMode === 'solo' || qpMode === 'duo' || qpMode === 'agency' ? qpMode : null);
      const phase: ResolvedPhase | null =
        hashPhase ?? (qpPhase === 'live' || qpPhase === 'predebut' ? qpPhase : null);
      return { mode, phase, echoes: urlParams.get('echoes'), hasHashMode: hashMode !== null };
    };

    const readSession = (k: string): string | null => {
      try {
        return window.sessionStorage.getItem(k);
      } catch {
        return null;
      }
    };
    const writeSession = (k: string, v: string): void => {
      try {
        window.sessionStorage.setItem(k, v);
      } catch {
        // Ignore private browsing storage limits
      }
    };

    const routeOv = parseUrlRouteOverrides();
    const qMode = routeOv.mode || readSession('vtuber_preview_mode');
    if (
      SITE_CONFIG.showModePreviewToggle &&
      (qMode === 'solo' || qMode === 'duo' || qMode === 'agency')
    ) {
      SITE_CONFIG.mode = qMode;
      writeSession('vtuber_preview_mode', qMode);
    }
    const qPhase = routeOv.phase || readSession('vtuber_preview_phase');
    if (
      SITE_CONFIG.showPhasePreviewToggle &&
      (qPhase === 'live' || qPhase === 'predebut')
    ) {
      SITE_CONFIG.phase = qPhase;
      writeSession('vtuber_preview_phase', qPhase);
    }
    const qEchoes = routeOv.echoes || readSession('vtuber_preview_echoes');
    if (qEchoes === '0' || qEchoes === 'false') {
      agencyEchoesEnabled = false;
    } else if (qEchoes === '1' || qEchoes === 'true') {
      agencyEchoesEnabled = true;
    } else {
      agencyEchoesEnabled = SITE_CONFIG.agency.ambientArtEchoes !== false;
    }
    // Keep clean #solo / #duo / #agency hash in the address bar when sharing tier links; normalize ?mode= to #mode
    if (SITE_CONFIG.showModePreviewToggle && routeOv.mode) {
      const targetHash = `#${routeOv.mode}${routeOv.phase ? `-${routeOv.phase}` : ''}`;
      if (window.location.search || window.location.hash !== targetHash) {
        try {
          window.history.replaceState(null, '', `${window.location.pathname || '/'}${targetHash}`);
        } catch {
          // Ignore restricted history API contexts
        }
      }
    } else if (window.location.search) {
      try {
        window.history.replaceState(null, '', window.location.pathname || '/');
      } catch {
        // Ignore restricted history API contexts
      }
    }

    activeMode = SITE_CONFIG.mode;
    if (SITE_CONFIG.phase === 'auto') {
      const bootTargetMs = Date.parse(getActiveDebutTimestamp());
      activePhase = Number.isFinite(bootTargetMs) && Date.now() < bootTargetMs ? 'predebut' : 'live';
    } else {
      activePhase = SITE_CONFIG.phase;
    }
    agencyLayer = activeMode === 'agency' ? 'hub' : 'talent';
    smoothSilhouette = activePhase === 'predebut' ? 1.0 : 0.0;
    bgTimerLayer.redraw();

    if (SITE_CONFIG.customColors?.obsidian) {
      document.body.style.backgroundColor = SITE_CONFIG.customColors.obsidian;
    }
    if (SITE_CONFIG.customColors?.gold && !/^#d6b26b$/i.test(SITE_CONFIG.customColors.gold)) {
      STAGE_THEMES[3].a.set(SITE_CONFIG.customColors.gold);
      STAGE_THEMES[1].b.set(SITE_CONFIG.customColors.gold);
      STAGE_THEMES[2].b.set(SITE_CONFIG.customColors.gold);
    }
    if (SITE_CONFIG.customColors?.cinnabar) {
      STAGE_THEMES[2].a.set(SITE_CONFIG.customColors.cinnabar);
    }
    if (SITE_CONFIG.customColors?.wisteria) {
      STAGE_THEMES[1].a.set(SITE_CONFIG.customColors.wisteria);
      STAGE_THEMES[3].b.set(SITE_CONFIG.customColors.wisteria);
    }

    if (phaseToggleBtn) phaseToggleBtn.hidden = !SITE_CONFIG.showPhasePreviewToggle;
    modeToggleBtn.hidden = !SITE_CONFIG.showModePreviewToggle;
    topLeftDock.hidden = !SITE_CONFIG.showPhasePreviewToggle && !SITE_CONFIG.showModePreviewToggle;
    creatorNotch.hidden = SITE_CONFIG.creator.showCreatorNotch === false;

    const unifiedLink = creatorNotch.querySelector('.cn-inline') as HTMLAnchorElement | undefined;
    if (unifiedLink) {
      unifiedLink.href = SITE_CONFIG.creator.commissionUrl || SITE_CONFIG.creator.portfolioUrl;
      const pEl = unifiedLink.querySelector('.cm-prefix');
      const fEl = unifiedLink.querySelector('.cm-first');
      const lEl = unifiedLink.querySelector('.cm-last');
      const lbEl = unifiedLink.querySelector('.cn-cta-label');
      if (pEl) pEl.textContent = SITE_CONFIG.creator.creditPrefix;
      if (fEl) fEl.textContent = SITE_CONFIG.creator.nameFirst;
      if (lEl) lEl.textContent = SITE_CONFIG.creator.nameLast;
      if (lbEl) lbEl.textContent = SITE_CONFIG.creator.commissionLabel;
    }
    const demoNoteEl = creatorNotch.querySelector('.cn-demo-note') as HTMLElement | null;
    if (demoNoteEl) {
      demoNoteEl.hidden = !SITE_CONFIG.showModePreviewToggle && !SITE_CONFIG.showPhasePreviewToggle;
    }
    syncDockLabels();
  } catch {
    // Use built-in SITE_CONFIG defaults
  }
}

async function bootLive2D(): Promise<void> {
  pixiApp = new Application();

  // Parallelize config JSONs, Pixi WebGL init, and Cubism module import so zero sequential waterfall!
  const pixiInitPromise = pixiApp.init({
    canvas: live2dCanvas,
    resizeTo: window,
    preference: 'webgl',
    backgroundAlpha: 0,
    autoDensity: true,
    resolution: dpr,
    antialias: false,
    preserveDrawingBuffer: false
  });
  const cubismImportPromise = import('untitled-pixi-live2d-engine/cubism');
  const fontsReadyPromise = Promise.all([
    document.fonts.load('700 42px "Barlow Condensed"').catch(() => undefined),
    document.fonts.load('600 35px "Barlow"').catch(() => undefined),
    document.fonts.load('800 64px "M PLUS 1"').catch(() => undefined),
    document.fonts.load('700 64px "Zen Kaku Gothic New"').catch(() => undefined)
  ]);

  // Parallelize site-data.json + catalog.pak + Pixi WebGL init + Cubism import so ZERO sequential network waterfall!
  const catalogPromise = fetchPakCatalog('/paks/catalog.pak');
  const [catalogResult] = await Promise.all([catalogPromise, loadRuntimeSiteData()]);
  await Promise.all([
    syncModelsFromManifest(catalogResult),
    loadedSchedule.length === 0
      ? fetch('/schedule.json')
          .then((res) => (res.ok ? res.json() : null))
          .then((parsed) => {
            if (Array.isArray(parsed) && parsed.length > 0) loadedSchedule = parsed as ScheduleItem[];
          })
          .catch(() => undefined)
      : Promise.resolve()
  ]);
  syncStageZeroAccent();

  // Start downloading the first visible model .pak IMMEDIATELY in parallel with Pixi init & Cubism chunk import!
  const firstTalentToPrefetch =
    activeMode === 'duo'
      ? getDuoPartners()[0] ?? activeTalent
      : activeTalent;
  if (firstTalentToPrefetch) {
    const useCompact = isPortrait || isLowPowerDevice || isUltraLowEndMobile;
    const rawCandidate =
      (useCompact && firstTalentToPrefetch.mobilePakUrl) ||
      firstTalentToPrefetch.pakUrl ||
      (/\.pak($|\?)/i.test(firstTalentToPrefetch.modelUrl) ? firstTalentToPrefetch.modelUrl : '');
    if (rawCandidate) {
      prefetchPakBuffer(encodeAssetPath(rawCandidate));
    }
  }

  const [, cubismPkg] = await Promise.all([pixiInitPromise, cubismImportPromise]);
  cubismModuleRef = cubismPkg;
  registerLive2DPakMiddleware(cubismPkg);

  pixiApp.ticker.stop();
  // Keep Pixi's shared ticker stopped universally so ALL 3 WebGL layers run in 1 lock-stepped hardware VSync rAF!
  Ticker.shared.stop();

  mainLayer = new Container();
  // On live phones, bypass offscreen FBO filter so Live2D renders natively at full 60fps with zero Adreno edge seams
  mainLayer.filters = isPortrait && activePhase === 'live' ? [] : [showcaseFilter];
  mainLayer.filterArea = new Rectangle(0, 0, window.innerWidth, window.innerHeight);

  pixiApp.stage.addChild(mainLayer);

  extensions.add(cubismPkg.Live2DPlugin);
  cubismPkg.configureCubismSDK({ memorySizeMB: isLowPowerDevice || isPortrait ? 84 : 192 });

  // Kick off Live2D model + texture download IMMEDIATELY while fonts & UI textures prepare!
  const modelMountPromise = mountModelsForCurrentMode();

  // Wait up to 650ms for fonts so 4G font downloads never stall first paint; re-redraw cleanly if they arrive later
  let fontsResolved = false;
  await Promise.race([
    fontsReadyPromise.then(() => {
      fontsResolved = true;
    }),
    new Promise((resolve) => setTimeout(resolve, 650))
  ]);

  const redrawVisibleUi = () => {
    navLayer.redraw();
    if (isPortrait) return;
    bgTimerLayer.redraw();
    for (const mg of morphGlyphs) mg.redraw();
    for (const dm of duoMemberGlyphs) dm.redraw();
    for (const jg of jpGlyphs) jg.redraw();
    affilLayer.redraw();
    introLabelLayer.redraw();
    s0MetaLayer.redraw();
    if (activeMode === 'agency') {
      agencyIntroSubLayer.redraw();
      agencyIntroLayer.redraw();
      hubOverviewLayer.redraw();
      hubTalentsInfoLayer.redraw();
      hubBroadcastLayer.redraw();
      hubBroadcastRightLayer.redraw();
      hubOfficialLayer.redraw();
      hubRosterRedraw?.();
    }
  };

  if (!isPortrait) {
    const heroNames = getHeroDisplayNames();
    rebuildHeroNameMeshes(heroNames.first, heroNames.last);
  }
  layoutMargins();
  redrawVisibleUi();

  // Compile ONLY currently active scenes on boot to eliminate main-thread shader/texture stalls
  for (const t of wallTexturesToPrewarm) {
    renderer.initTexture(t);
  }
  talentUiGroup.visible = !isPortrait && !isHubView();
  hubUiGroup.visible = !isPortrait && isHubView();
  pbrVideoBox.visible = false;
  pbrSlabMaterial.opacity = 0;
  videoShaderMat.uniforms.uOpacity.value = 0;
  wallMat.uniforms.uBgTimerAlpha.value = 0;
  introLabelMat.uniforms.uVis.value = 0;
  affilMat.uniforms.uVis.value = 0;
  s0MetaMat.uniforms.uVis.value = 0;
  for (const jg of jpGlyphs) jg.mat.uniforms.uVis.value = 0;
  agencyIntroSubMesh.visible = false;
  agencyIntroSubMat.uniforms.uVis.value = 0;
  agencyHeroTitleMesh.visible = false;
  agencyHeroTitleMat.uniforms.uVis.value = 0;
  for (const tr of agencyTitleTrails) {
    tr.mesh.visible = false;
    tr.mat.uniforms.uVis.value = 0;
  }
  agencyFxMesh.visible = false;
  agencyFxMat.uniforms.uWarp.value = 0;
  agencyFxMat.uniforms.uImpact.value = 0;
  hubOverviewMat.uniforms.uVis.value = 0;
  hubTalentsInfoMat.uniforms.uVis.value = 0;
  hubBroadcastMat.uniforms.uVis.value = 0;
  hubBroadcastRightMat.uniforms.uVis.value = 0;
  hubOfficialMat.uniforms.uVis.value = 0;
  for (const mg of morphGlyphs) mg.mat.uniforms.uVis.value = 0;
  for (const p of laterStagePanels) p.mat.uniforms.uVis.value = 0;

  renderer.compile(wallScene, orthoCam);
  if (!isPortrait) {
    renderer.compile(bgSmokeScene, bgSmokeCam);
    if (activeMode === 'duo') renderer.compile(duoSplineScene, orthoCam);
    if (activeMode === 'agency') {
      renderer.compile(agencyArchScene, agencyArchCam);
      syncAgencyEchoTextures();
      renderer.compile(agencyEchoScene, uiCam);
    }
    const fx = ensureFxRenderer();
    fx.compile(uiScene, uiCam);
    fx.compile(fxScene, fxCam);
  }
  bootConfigReady = true;

  // In Agency Hub (Stage 0 Overview), no Live2D model is shown yet, so play the Overview intro immediately
  // while Talent #1 loads quietly in the background for Stage 1!
  if (isHubView()) {
    modelReady = true;
    lastTime = performance.now();
    if (isPortrait) renderMobileDeck();
    void modelMountPromise;
  } else {
    await modelMountPromise;
    // Pre-compile Duo Partner 2 exit filter + offscreen FBO once during loading so ZERO 1-frame stutter fires at t=1.65s!
    if (activeMode === 'duo' && secondarySlot.model && pixiApp) {
      const prevVis = secondarySlot.model.visible;
      secondarySlot.model.visible = true;
      secondarySlot.model.filters = [duoP2ExitFilter];
      try {
        pixiApp.render();
      } catch {
        // Ignore if WebGL context is busy
      }
      secondarySlot.model.filters = [];
      secondarySlot.model.visible = prevVis;
    }
    modelReady = true;
    lastTime = performance.now();
    if (isPortrait) renderMobileDeck();
  }

  // Spread off-stage desktop panel redraws & texture uploads across gentle spaced slices AFTER the opening intro settles
  // (never uploads 7 unused Agency canvases in Solo/Duo, eliminating the post-intro 1-frame GPU/CPU stutter!)
  if (!isPortrait) {
    const fx = ensureFxRenderer();
    const warmQueue: Array<() => void> = [
      () => {
        videoFaceLayer.redraw();
        fx.initTexture(videoFaceLayer.tex);
      },
      () => {
        s1PanelLayer.redraw();
        fx.initTexture(s1PanelLayer.tex);
      },
      () => {
        s2PanelLayer.redraw();
        fx.initTexture(s2PanelLayer.tex);
      },
      () => {
        s3PanelLayer.redraw();
        fx.initTexture(s3PanelLayer.tex);
      },
      () => {
        fx.initTexture(pbrTextures.map);
        fx.initTexture(pbrTextures.roughnessMap);
        fx.initTexture(pbrTextures.normalMap);
        fx.compile(pbrScene, uiCam);
        fxRendererWarmed = true;
      }
    ];
    let warmIdx = 0;
    const runNextWarmStep = () => {
      if (isPortrait || warmIdx >= warmQueue.length) return;
      // Wait until the opening intro finishes so Duo/Solo/Agency intros stay 100% locked at native refresh rate
      if (introClock < (activeMode === 'agency' ? 1.8 : 3.9)) {
        setTimeout(runNextWarmStep, 350);
        return;
      }
      warmQueue[warmIdx++]();
      if (warmIdx < warmQueue.length) {
        setTimeout(runNextWarmStep, 120);
      }
    };
    setTimeout(runNextWarmStep, activeMode === 'agency' ? 1900 : 4000);
  }

  if (!fontsResolved) {
    void fontsReadyPromise.then(() => {
      redrawVisibleUi();
      if (!isPortrait) {
        videoFaceLayer.redraw();
        s1PanelLayer.redraw();
        s2PanelLayer.redraw();
        s3PanelLayer.redraw();
      }
    });
  }
}

void bootLive2D();

// ============================================================================
// 7. MODE SWITCHING (SOLO / DUO / AGENCY), NAVIGATION, DOCK & INTERACTION
// ============================================================================
let smoothStage = 0;
let transPulse = 1.0;
let smoothSilhouette = activePhase === 'predebut' ? 1.0 : 0.0;

const STAGE_THEMES = [
  { a: new THREE.Color('#f2f0ec'), b: new THREE.Color('#9aa0b4'), amb: [0.07, 0.07, 0.10] as const, dir: [-0.55, -0.60] as const },
  { a: new THREE.Color('#9aa0b4'), b: new THREE.Color('#f2f0ec'), amb: [0.07, 0.08, 0.12] as const, dir: [0.55, -0.55] as const },
  { a: new THREE.Color('#e4e2ea'), b: new THREE.Color('#9aa0b4'), amb: [0.09, 0.06, 0.08] as const, dir: [-0.60, -0.50] as const },
  { a: new THREE.Color('#f2f0ec'), b: new THREE.Color('#9aa0b4'), amb: [0.07, 0.08, 0.11] as const, dir: [0.50, -0.70] as const }
];

const curAccentA = STAGE_THEMES[0].a.clone();
const curAccentB = STAGE_THEMES[0].b.clone();

function toEditorialTitleCase(raw: string): string {
  return String(raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length <= 2 && /^[A-Z0-9]+$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}

function syncDocumentTitle(): void {
  let nextTitle = 'Official VTuber Showcase';
  if (activeMode === 'agency') {
    const agencyName = toEditorialTitleCase(SITE_CONFIG.agency.name || 'VTuber Agency');
    if (agencyLayer === 'talent' && activeTalent) {
      const talName = toEditorialTitleCase(`${activeTalent.firstName} ${activeTalent.lastName}`);
      nextTitle = talName ? `${talName} | ${agencyName}` : `${agencyName} — Official Site`;
    } else {
      nextTitle = `${agencyName} — Official Site`;
    }
  } else if (activeMode === 'duo') {
    const unitName = toEditorialTitleCase(`${SITE_CONFIG.duo.unitFirst} ${SITE_CONFIG.duo.unitLast}`);
    nextTitle = unitName ? `${unitName} — Official Site` : 'Official VTuber Duo';
  } else if (activeTalent) {
    const soloName = toEditorialTitleCase(`${activeTalent.firstName} ${activeTalent.lastName}`);
    nextTitle = soloName ? `${soloName} — Official Site` : 'Official VTuber Showcase';
  }
  if (document.title !== nextTitle) {
    document.title = nextTitle;
  }
}

function syncStageZeroAccent(): void {
  syncDocumentTitle();
  if (isHubView()) {
    // Clean neutral porcelain-white & moonlit-slate Agency Palette (zero gold flash before model palette resolves)
    const talA = primarySlot.autoAccentA || '#f2f0ec';
    const talB = primarySlot.autoAccentB || '#9aa0b4';
    STAGE_THEMES[0].a.set('#f2f0ec');
    STAGE_THEMES[0].b.set('#9aa0b4');
    STAGE_THEMES[1].a.set(talA);
    STAGE_THEMES[1].b.set(talB);
    STAGE_THEMES[2].a.set('#c43a3e');
    STAGE_THEMES[2].b.set('#e8e6ee');
    STAGE_THEMES[3].a.set('#9aa0b4');
    STAGE_THEMES[3].b.set('#f2f0ec');
    return;
  }

  const activeSlot =
    activeMode === 'duo' && duoActiveIdx === 1 && secondarySlot.model ? secondarySlot : primarySlot;

  const autoA = activeSlot.autoAccentA || '#f2f0ec';
  const autoB = activeSlot.autoAccentB || '#9aa0b4';

  // Harmonize all 4 stage backgrounds softly with the active model's auto-detected theme palette
  STAGE_THEMES[0].a.set(autoA);
  STAGE_THEMES[0].b.set(autoB);
  STAGE_THEMES[1].a.set(autoB).lerp(new THREE.Color('#8e84b8'), 0.45);
  STAGE_THEMES[1].b.set(autoA);
  STAGE_THEMES[2].a.set(autoA).lerp(new THREE.Color('#c8373b'), 0.35);
  STAGE_THEMES[2].b.set(autoB);
  STAGE_THEMES[3].a.set(autoA);
  STAGE_THEMES[3].b.set(autoB).lerp(new THREE.Color('#8e84b8'), 0.40);
  syncActiveLive2dResolution();
}

function redrawAllTalentPanels(): void {
  navLayer.redraw();
  if (isPortrait) {
    renderMobileDeck();
    return;
  }
  const heroNames = getHeroDisplayNames();
  rebuildHeroNameMeshes(heroNames.first, heroNames.last);
  layoutMargins();
  introLabelLayer.redraw();
  affilLayer.redraw();
  videoFaceLayer.redraw();
  s0MetaLayer.redraw();
  s1PanelLayer.redraw();
  s2PanelLayer.redraw();
  s3PanelLayer.redraw();
}

function resetFormExpressionsImmediate(): void {
  for (let i = activeSpellBolts.length - 1; i >= 0; i--) {
    const b = activeSpellBolts[i];
    fxScene.remove(b.mesh);
    b.mesh.geometry.dispose();
    b.mat.dispose();
  }
  activeSpellBolts.length = 0;
  primarySlot.activeExpSet.clear();
  primarySlot.lastToggledExpId = '';
  secondarySlot.activeExpSet.clear();
  secondarySlot.lastToggledExpId = '';
  unloadCloseupModel();
  if (!isPortrait) s1PanelLayer.redraw();
}



function switchDuoStagePartner(nextIdx: 0 | 1, openMemberProfile = false): void {
  if (activeMode !== 'duo') return;
  if (!isPortrait && duoSwapPhase !== 'idle') return;
  if (nextIdx === duoActiveIdx) {
    if (openMemberProfile && duoProfileView !== 'member') {
      duoProfileView = 'member';
      syncStageZeroAccent();
      redrawAllTalentPanels();
    }
    return;
  }
  stopVoiceCue();
  resetFormExpressionsImmediate();
  if (openMemberProfile) {
    duoProfileView = 'member';
  }

  // On phones, swap instantly with zero 240ms invisible filter stall, zero 680ms lockout, and zero canvas DOM rebuild!
  if (isPortrait) {
    duoPendingIdx = null;
    duoSwapPhase = 'idle';
    duoActiveIdx = nextIdx;
    portraitCamInit = false;
    if (primarySlot.model) {
      primarySlot.model.visible = duoActiveIdx === 0;
      primarySlot.model.alpha = 1;
    }
    if (secondarySlot.model) {
      secondarySlot.model.visible = duoActiveIdx === 1;
      secondarySlot.model.alpha = 1;
    }
    talentSummonClock = 0.08;
    syncStageZeroAccent();
    syncDuoSwitcherActiveInPlace();
    renderMobileDeck();
    return;
  }

  duoPendingIdx = nextIdx;
  duoSwapPhase = 'out';
  duoSwapTimer = 0;
  transPulse = 0.001;
}

let agencyHubSwapBusy = false;

async function switchAgencyHubTalent(idx: number): Promise<void> {
  if (idx < 0 || idx >= resolvedTalents.length) return;
  if (!isPortrait && agencyHubSwapBusy) return;
  if (idx === activeTalentIdx) return;

  if (isPortrait) {
    // Instant tactile UI switch on phone: close slider, highlight active icon, update deck immediately, cancel stale loads cleanly!
    setMobileTalentDrawerOpen(false);
    activeTalentIdx = idx;
    activeTalent = resolvedTalents[idx];
    loadedSchedule = [...(activeTalent.schedule ?? [])];
    agencyHubSubTab = 'identity';
    pendingAgencyTab = null;
    agencyTabPhase = 'idle';
    portraitCamInit = false;
    syncMobileTalentDrawerActive();
    syncStageZeroAccent();
    renderMobileDeck();
    agencySwapDissolve = 1.0;
    await mountModelsForCurrentMode();
    syncStageZeroAccent();
    return;
  }

  agencyHubSwapBusy = true;
  try {
    // Smooth silk-vapor dissolve-out of previous model before loading the newly clicked talent
    const startMs = performance.now();
    await new Promise<void>((resolve) => {
      const stepOut = (now: number) => {
        const p = Math.min(1, (now - startMs) / 210);
        agencySwapDissolve = 1.0 - easeInOutCubic(p);
        if (p < 1) requestAnimationFrame(stepOut);
        else resolve();
      };
      requestAnimationFrame(stepOut);
    });

    activeTalentIdx = idx;
    activeTalent = resolvedTalents[idx];
    loadedSchedule = [...(activeTalent.schedule ?? [])];
    agencyHubSubTab = 'identity';
    pendingAgencyTab = null;
    agencyTabPhase = 'idle';
    if (activePhase === 'predebut') bgTimerLayer.redraw();
    hubTalentsInfoLayer.redraw();
    syncAgencyRosterActiveInPlace();
    transPulse = 0.001;
    await mountModelsForCurrentMode();
    agencySwapDissolve = 1.0;
    syncStageZeroAccent();
  } finally {
    agencyHubSwapBusy = false;
  }
}

async function enterAgencyTalent(idx: number): Promise<void> {
  if (idx < 0 || idx >= resolvedTalents.length) return;
  stopVoiceCue();
  resetFormExpressionsImmediate();

  activeTalentIdx = idx;
  activeTalent = resolvedTalents[idx];
  loadedSchedule = [...(activeTalent.schedule ?? [])];
  agencyLayer = 'talent';
  profileSubTab = 'identity';
  pendingProfileTab = null;
  targetStage = 0;
  smoothStage = 0;
  transPulse = 0.001;
  heroCycleClock = 0;

  talentUiGroup.visible = !isPortrait;
  hubUiGroup.visible = false;
  syncStageZeroAccent();
  if (!isPortrait && activePhase === 'predebut') bgTimerLayer.redraw();
  redrawAllTalentPanels();

  await mountModelsForCurrentMode();
}

async function returnToAgencyRoster(): Promise<void> {
  if (activeMode !== 'agency') return;
  stopVoiceCue();
  resetFormExpressionsImmediate();

  agencyLayer = 'hub';
  targetStage = 1;
  smoothStage = 1;
  transPulse = 0.001;

  talentUiGroup.visible = false;
  hubUiGroup.visible = !isPortrait;
  syncStageZeroAccent();
  if (!isPortrait) {
    hubTalentsInfoLayer.redraw();
    videoFaceLayer.redraw();
  }
  hubRosterRedraw?.();
  navLayer.redraw();
  if (isPortrait) renderMobileDeck();

  await mountModelsForCurrentMode();
}

const phaseToggleBtn = document.getElementById('phase-toggle') as HTMLButtonElement;

const topLeftDock = document.createElement('div');
topLeftDock.id = 'top-left-dock';
document.body.appendChild(topLeftDock);
if (phaseToggleBtn) {
  topLeftDock.appendChild(phaseToggleBtn);
}

const modeToggleBtn = document.createElement('button');
modeToggleBtn.id = 'mode-toggle';
modeToggleBtn.type = 'button';
if (SITE_CONFIG.showModePreviewToggle) {
  topLeftDock.appendChild(modeToggleBtn);
}

const echoToggleBtn = document.createElement('button');
echoToggleBtn.id = 'echo-toggle';
echoToggleBtn.type = 'button';
topLeftDock.appendChild(echoToggleBtn);

const creatorNotch = document.createElement('div');
creatorNotch.id = 'creator-notch';
creatorNotch.innerHTML = `<a class="cn-inline" href="${SITE_CONFIG.creator.commissionUrl || SITE_CONFIG.creator.portfolioUrl}" target="_blank" rel="noopener noreferrer"><span class="cm-prefix">${SITE_CONFIG.creator.creditPrefix}</span><span class="cm-first">${SITE_CONFIG.creator.nameFirst}</span><span class="cm-last">${SITE_CONFIG.creator.nameLast}</span><span class="cn-cta-label">${SITE_CONFIG.creator.commissionLabel}</span></a><span class="cn-demo-note">Live demo preview &nbsp;&nbsp; All Live2D model rights belong to their original owners</span>`;
document.body.appendChild(creatorNotch);

function syncDockLabels(): void {
  if (phaseToggleBtn) {
    phaseToggleBtn.textContent = `Phase: ${activePhase === 'predebut' ? 'Pre-Debut' : 'Live'}`;
  }
  const modeLabel = activeMode === 'solo' ? 'Solo' : activeMode === 'duo' ? 'Duo' : 'Agency';
  modeToggleBtn.textContent = `Mode: ${modeLabel}`;
  echoToggleBtn.textContent = `Backdrop Art: ${agencyEchoesEnabled ? 'On' : 'Off'}`;
  echoToggleBtn.hidden = isPortrait || activeMode !== 'agency';
}

function syncPhaseUI(): void {
  syncDockLabels();
  if (activePhase === 'predebut') {
    resetFormExpressionsImmediate();
  }
  duoSwitcherRedraw();
  navLayer.redraw();
  affilLayer.redraw();
  videoFaceLayer.redraw();
  s0MetaLayer.redraw();
  s1PanelLayer.redraw();
  s2PanelLayer.redraw();
  if (isPortrait) renderMobileDeck();
}

const modeFadeVeil = document.createElement('div');
modeFadeVeil.id = 'mode-fade-veil';
document.body.appendChild(modeFadeVeil);

let isReloadingPreview = false;

function reloadWithPreviewState(nextMode: SiteMode, nextPhase: ResolvedPhase, forceHash = false): void {
  if (isReloadingPreview) return;
  isReloadingPreview = true;
  modeFadeVeil.classList.add('is-active');
  try {
    window.sessionStorage.setItem('vtuber_preview_mode', nextMode);
    window.sessionStorage.setItem('vtuber_preview_phase', nextPhase);
  } catch {
    // Ignore restricted storage contexts
  }
  const keepHash = forceHash || Boolean(window.location.hash);
  const nextUrl = `${window.location.origin}${window.location.pathname || '/'}${keepHash ? `#${nextMode}` : ''}`;
  window.setTimeout(() => {
    window.location.replace(nextUrl);
    // Changing only the hash on the same pathname does not reload the document, so force reload cleanly
    if (keepHash) window.location.reload();
  }, 220);
}

window.addEventListener('hashchange', () => {
  if (isReloadingPreview || !SITE_CONFIG.showModePreviewToggle) return;
  const tokens = (window.location.hash || '').replace(/^#\/?/, '').trim().toLowerCase().split(/[-/_&=]+/).filter(Boolean);
  let hMode: SiteMode | null = null;
  let hPhase: ResolvedPhase | null = null;
  for (const tk of tokens) {
    if (!hMode && (tk === 'solo' || tk === 'duo' || tk === 'agency')) hMode = tk;
    else if (!hPhase && (tk === 'live' || tk === 'predebut')) hPhase = tk;
  }
  if (hMode && (hMode !== activeMode || (hPhase && hPhase !== activePhase))) {
    reloadWithPreviewState(hMode, hPhase ?? activePhase, true);
  }
});

if (phaseToggleBtn) {
  phaseToggleBtn.hidden = !SITE_CONFIG.showPhasePreviewToggle;
  phaseToggleBtn.addEventListener('click', () => {
    const nextPhase: ResolvedPhase = activePhase === 'predebut' ? 'live' : 'predebut';
    reloadWithPreviewState(activeMode, nextPhase);
  });
}

modeToggleBtn.hidden = !SITE_CONFIG.showModePreviewToggle;
modeToggleBtn.addEventListener('click', () => {
  const order: SiteMode[] = ['solo', 'duo', 'agency'];
  const nextMode = order[(order.indexOf(activeMode) + 1) % order.length];
  reloadWithPreviewState(nextMode, activePhase);
});

echoToggleBtn.addEventListener('click', () => {
  agencyEchoesEnabled = !agencyEchoesEnabled;
  try {
    window.sessionStorage.setItem('vtuber_preview_echoes', agencyEchoesEnabled ? '1' : '0');
  } catch {
    // Ignore storage limits
  }
  if (agencyEchoesEnabled) syncAgencyEchoTextures();
  syncDockLabels();
});

topLeftDock.hidden = !SITE_CONFIG.showPhasePreviewToggle && !SITE_CONFIG.showModePreviewToggle && (isPortrait || activeMode !== 'agency');
creatorNotch.hidden = SITE_CONFIG.creator.showCreatorNotch === false;
syncDockLabels();

function goToStage(idx: number): void {
  const clamped = Math.max(0, Math.min(3, idx));
  if (clamped === targetStage) return;
  if (!isHubView() && targetStage === 1 && clamped !== 1) {
    resetFormExpressionsImmediate();
  }
  targetStage = clamped;
  // On phone/portrait, skip the scroll glowy arc shockwave
  if (!isPortrait) {
    transPulse = 0.001;
  }
  navLayer.redraw();
  if (isPortrait) renderMobileDeck();
}

let wheelCooldown = 0;
window.addEventListener(
  'wheel',
  (e) => {
    if (!videoModal.hidden) return;
    const now = performance.now();
    if (now - wheelCooldown < 260 || Math.abs(e.deltaY) < 8) return;
    wheelCooldown = now;
    goToStage(targetStage + (e.deltaY > 0 ? 1 : -1));
  },
  { passive: true }
);

let touchStartY = 0;
let touchStartX = 0;
let touchStartedInDeck = false;
window.addEventListener(
  'touchstart',
  (e) => {
    if (!videoModal.hidden || e.touches.length !== 1) return;
    const tgt = e.target as HTMLElement | null;
    touchStartedInDeck = Boolean(tgt?.closest('#mobile-stage-deck') || tgt?.closest('#mobile-talent-drawer'));
    touchStartY = e.touches[0].clientY;
    touchStartX = e.touches[0].clientX;
  },
  { passive: true }
);
window.addEventListener(
  'touchend',
  (e) => {
    if (!videoModal.hidden || e.changedTouches.length !== 1) return;
    if (touchStartedInDeck) {
      touchStartedInDeck = false;
      return;
    }
    const dy = touchStartY - e.changedTouches[0].clientY;
    const dx = Math.abs(touchStartX - e.changedTouches[0].clientX);
    if (Math.abs(dy) > 54 && Math.abs(dy) > dx * 1.35) {
      const now = performance.now();
      if (now - wheelCooldown < 420) return;
      wheelCooldown = now;
      goToStage(targetStage + (dy > 0 ? 1 : -1));
    }
  },
  { passive: true }
);

window.addEventListener('keydown', (e) => {
  if (!videoModal.hidden) return;
  if (e.key === 'Escape' && activeMode === 'agency' && agencyLayer === 'talent') {
    void returnToAgencyRoster();
    return;
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowRight') goToStage(targetStage + 1);
  if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') goToStage(targetStage - 1);
});

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2(-10, -10);
let hoveredZone: HitZone | null = null;
let videoBoxHovered = false;
const stageVis = [0, 0, 0];
const hubStageVis = [0, 0, 0, 0];

function getMainExpressionTargetUv(slot: ModelSlot, expId: string): [number, number] {
  const reg = slot.ensureExpRegion?.(expId) ?? slot.expRegionMap.get(expId);
  if (slot.model) {
    const W = Math.max(1, window.innerWidth);
    const H = Math.max(1, window.innerHeight);
    const modelCenterU = THREE.MathUtils.clamp(slot.model.position.x / W, 0.16, 0.82);
    const localCx = reg ? THREE.MathUtils.clamp(reg.cxLocal, -slot.origWidth * 0.20, slot.origWidth * 0.20) : 0;
    const localCy = reg ? reg.cyLocal : (slot.headTopFrac + 0.14 - 0.20) * slot.origHeight;
    const targetPxX = slot.model.position.x + localCx * slot.model.scale.x;
    const targetPxY = slot.model.position.y + localCy * slot.model.scale.y;
    const uClamped = THREE.MathUtils.clamp(targetPxX / W, modelCenterU - 0.10, modelCenterU + 0.10);
    const vClamped = THREE.MathUtils.clamp(targetPxY / H, 0.14, isPortrait ? 0.56 : 0.78);
    return [uClamped, vClamped];
  }
  return isPortrait ? [0.50, 0.28] : [STAGE_X[1], 0.44];
}

function activateExpressionWithLimit(slot: ModelSlot, expId: string): void {
  const limit = isPortrait ? 3 : MAX_ACTIVE_EXPRESSIONS;
  while (!slot.activeExpSet.has(expId) && slot.activeExpSet.size >= limit) {
    const oldest = slot.activeExpSet.values().next().value;
    if (oldest) slot.activeExpSet.delete(oldest);
    else break;
  }
  slot.ensureExpRegion?.(expId);
  slot.activeExpSet.add(expId);
  slot.lastToggledExpId = expId;
  const [impU, impV] = getMainExpressionTargetUv(slot, expId);
  mainImpactCenterU = impU;
  mainImpactCenterV = impV;
  closeupMorphVeil = 1.0;
}

function launchExpressionProjectile(slot: ModelSlot, expId: string): void {
  if (activeSpellBolts.some((b) => b.expId === expId && b.slot === slot)) return;

  const panel = laterStagePanels[0].mesh;
  const btnUv = expButtonUvMap.get(expId) ?? [0.5, 0.5];
  const worldOrigin = new THREE.Vector3(
    panel.position.x + (btnUv[0] - 0.5) * panel.scale.x,
    panel.position.y + (btnUv[1] - 0.5) * panel.scale.y,
    0
  );
  uiCam.updateMatrixWorld();
  const ndcOrigin = worldOrigin.project(uiCam);

  const boltZ = 0.2;
  const fxDist = fxCam.position.z - boltZ;
  const fxHalfH = Math.tan(THREE.MathUtils.degToRad(fxCam.fov * 0.5)) * fxDist;
  const fxHalfW = fxHalfH * fxCam.aspect;

  const startX = ndcOrigin.x * fxHalfW;
  const startY = ndcOrigin.y * fxHalfH;
  // Aim directly at the MAIN Live2D model's exact expression focal region (never the old 2nd render slot!)
  const [uTarget, vTarget] = getMainExpressionTargetUv(slot, expId);
  const endX = (uTarget * 2 - 1) * fxHalfW;
  const endY = (1 - vTarget * 2) * fxHalfH;

  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SPELL_BOLT_VERT,
    fragmentShader: SPELL_BOLT_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: elapsed },
      uProgress: { value: 0 },
      uAccentA: { value: curAccentA.clone() },
      uAccentB: { value: curAccentB.clone() }
    }
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.20), mat);
  mesh.position.set(startX, startY, 0.2);
  fxScene.add(mesh);

  slot.lastToggledExpId = expId;
  activeSpellBolts.push({
    slot,
    expId,
    mesh,
    mat,
    startX,
    startY,
    endX,
    endY,
    arcH: 0.24 + Math.random() * 0.20,
    progress: 0
  });
}

function findHitInMesh(mesh: THREE.Mesh, stageIdx: number): HitZone | null {
  const hits = raycaster.intersectObject(mesh, false);
  if (hits.length > 0 && hits[0].uv) {
    const { x: u, y: v } = hits[0].uv;
    for (const z of hitZones) {
      if (z.stageIdx === stageIdx && u >= z.uvBox[0] && u <= z.uvBox[2] && v >= z.uvBox[1] && v <= z.uvBox[3]) {
        return z;
      }
    }
  }
  return null;
}

function updateHover(): void {
  if (!videoModal.hidden) {
    document.body.style.cursor = 'default';
    return;
  }
  raycaster.setFromCamera(pointerNDC, uiCam);
  hoveredZone = null;
  videoBoxHovered = false;

  if (!hoveredZone && pbrVideoBox.visible && videoShaderMat.uniforms.uOpacity.value > 0.35) {
    const vHits = raycaster.intersectObject(pbrVideoBox, false);
    if (vHits.length > 0) videoBoxHovered = true;
  }

  if (!hoveredZone && !videoBoxHovered) {
    if (isHubView()) {
      if (hubStageVis[0] > 0.45) {
        hoveredZone = findHitInMesh(hubOverviewMesh, 10);
      } else if (hubStageVis[1] > 0.45) {
        hoveredZone = findHitInMesh(hubTalentsInfoMesh, 14);
      } else if (hubStageVis[2] > 0.45) {
        hoveredZone = findHitInMesh(hubBroadcastMesh, 12) ?? findHitInMesh(hubBroadcastRightMesh, 15);
      } else if (hubStageVis[3] > 0.45) {
        hoveredZone = findHitInMesh(hubOfficialMesh, 13);
      }
    } else {
      if (targetStage === 0 && s0MetaMat.uniforms.uVis.value > 0.45) {
        hoveredZone = findHitInMesh(s0MetaMesh, 0);
      } else {
        for (let idx = 0; idx < laterStagePanels.length; idx++) {
          if (stageVis[idx] < 0.45) continue;
          hoveredZone = findHitInMesh(laterStagePanels[idx].mesh, idx + 1);
          if (hoveredZone) break;
        }
      }
    }
  }



  const setBox = (mat: THREE.ShaderMaterial, expectedStage: number) => {
    const box = mat.uniforms.uHoverBox.value as THREE.Vector4;
    if (hoveredZone && hoveredZone.stageIdx === expectedStage) {
      box.set(...hoveredZone.uvBox);
    } else {
      box.set(-1, -1, -1, -1);
    }
  };

  setBox(s0MetaMat, 0);
  setBox(laterStagePanels[0].mat, 1);
  setBox(laterStagePanels[1].mat, 2);
  setBox(laterStagePanels[2].mat, 3);
  setBox(hubOverviewMat, 10);
  setBox(hubTalentsInfoMat, 14);
  setBox(hubBroadcastMat, 12);
  setBox(hubBroadcastRightMat, 15);
  setBox(hubOfficialMat, 13);

  document.body.style.cursor = videoBoxHovered || hoveredZone ? 'pointer' : 'default';
}

window.addEventListener('pointermove', (e) => {
  if (isPortrait) return;
  pointerNDC.set(
    (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1,
    -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1)
  );
  updateHover();
});

window.addEventListener('click', (e) => {
  const tgt = e.target as HTMLElement;
  if (
    tgt?.closest('#phase-toggle') ||
    tgt?.closest('#mode-toggle') ||
    tgt?.closest('#video-modal') ||
    tgt?.closest('#top-left-dock') ||
    tgt?.closest('#top-right-nav') ||
    tgt?.closest('#duo-notch') ||
    tgt?.closest('#agency-roster-bar') ||
    tgt?.closest('#creator-notch') ||
    tgt?.closest('#mobile-stage-deck') ||
    tgt?.closest('#mobile-talent-drawer')
  ) {
    return;
  }
  pointerNDC.set(
    (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1,
    -((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1)
  );
  updateHover();

  if (videoBoxHovered) {
    openVideoPlayer();
    return;
  }

  if (!hoveredZone) return;

  if (hoveredZone.action === 'nav' && hoveredZone.navTarget !== undefined) {
    goToStage(hoveredZone.navTarget);
  } else if (hoveredZone.action === 'backToRoster') {
    void returnToAgencyRoster();
  } else if (hoveredZone.action === 'agencyTab') {
    const nextT = hoveredZone.id === 'ag_notes' ? 'notes' : 'identity';
    const curEff = pendingAgencyTab ?? agencyHubSubTab;
    if (nextT !== curEff) {
      pendingAgencyTab = nextT;
      agencyTabPhase = 'out';
      agencyTabTimer = 0;
    }
  } else if (hoveredZone.action === 'enterTalentShowcase') {
    void enterAgencyTalent(activeTalentIdx);
  } else if (hoveredZone.action === 'openVideo') {
    openVideoPlayer();
  } else if (hoveredZone.action === 'broadcastFilter') {
    const nextF = hoveredZone.id.replace('bfilter_', '');
    if (nextF !== broadcastCategoryFilter) {
      broadcastCategoryFilter = nextF;
      hubBroadcastLayer.redraw();
      updateHover();
    }
  } else if (hoveredZone.action === 'profileTab') {
    const nextTab = hoveredZone.id === 'tab_notes' ? 'notes' : 'identity';
    const currentEffective = pendingProfileTab ?? profileSubTab;
    if (nextTab !== currentEffective) {
      pendingProfileTab = nextTab;
      profileTabPhase = 'out';
      profileTabTimer = 0;
    }
  } else if (hoveredZone.action === 'duoProfile') {
    const nextView: DuoProfileView = hoveredZone.id === 'duo_member' ? 'member' : 'shared';
    const needsTabSwitch = (pendingProfileTab ?? profileSubTab) !== 'identity';
    if (nextView !== duoProfileView || needsTabSwitch) {
      duoProfileView = nextView;
      pendingProfileTab = 'identity';
      profileTabPhase = 'out';
      profileTabTimer = 0;
      syncStageZeroAccent();
    }
  } else if (hoveredZone.action === 'exp') {
    const nowClick = performance.now();
    if (nowClick - lastExpClickMs < EXP_CLICK_COOLDOWN_MS) return;
    lastExpClickMs = nowClick;

    const formSlot = getActiveFormSlot();
    const slot = formSlot;
    if (formSlot.activeExpSet.has(hoveredZone.id)) {
      formSlot.lastToggledExpId = hoveredZone.id;
      formSlot.activeExpSet.delete(hoveredZone.id);
      closeupCancelWave = 1.0;
      s1PanelLayer.redraw();
    } else {
      launchExpressionProjectile(slot, hoveredZone.id);
    }
  } else if (hoveredZone.action === 'voiceCue') {
    triggerVoiceCue(hoveredZone.id, hoveredZone.audioUrl);
  } else if (hoveredZone.action === 'link' && hoveredZone.url) {
    if (/^mailto:/i.test(hoveredZone.url)) {
      window.location.href = hoveredZone.url;
    } else {
      window.open(hoveredZone.url, '_blank', 'noopener,noreferrer');
    }
  }
});

window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const prevPortrait = isPortrait;
  const nextPortrait = isPortraitViewport();
  if (nextPortrait && !prevPortrait) {
    unloadCloseupModel(true);
  }
  isPortrait = nextPortrait;
  adaptiveQuality = isPortrait ? 0.1 : isLowPowerDevice ? 0.4 : 1.0;
  wallMat.uniforms.uQuality.value = adaptiveQuality;
  if (primarySlot.model?.automator) primarySlot.model.automator.autoUpdate = false;
  if (secondarySlot.model?.automator) secondarySlot.model.automator.autoUpdate = false;
  Ticker.shared.stop();
  const nextScales = computeViewportScales();
  bgDpr = nextScales.bgScale;
  dpr = nextScales.l2dScale;
  uiDpr = nextScales.uiScale;
  renderer.setPixelRatio(bgDpr);
  renderer.setSize(w, h);
  syncActiveLive2dResolution();
  if (nextPortrait) {
    if (fxRenderer) {
      fxRenderer.setPixelRatio(1);
      fxRenderer.setSize(1, 1, false);
    }
    fxCanvas.style.display = 'none';
  } else {
    const fx = ensureFxRenderer();
    fx.setPixelRatio(uiDpr);
    fx.setSize(w, h, true);
    fxCanvas.style.display = 'block';
    if (!fxRendererWarmed) {
      const heroNames = getHeroDisplayNames();
      if (morphGlyphs.length === 0) rebuildHeroNameMeshes(heroNames.first, heroNames.last);
      bgTimerLayer.redraw();
      affilLayer.redraw();
      introLabelLayer.redraw();
      s0MetaLayer.redraw();
      videoFaceLayer.redraw();
      s1PanelLayer.redraw();
      s2PanelLayer.redraw();
      s3PanelLayer.redraw();
      agencyIntroSubLayer.redraw();
      agencyIntroLayer.redraw();
      hubOverviewLayer.redraw();
      hubTalentsInfoLayer.redraw();
      hubBroadcastLayer.redraw();
      hubBroadcastRightLayer.redraw();
      hubOfficialLayer.redraw();
      hubRosterRedraw?.();
      for (const t of allTexturesToPrewarm) fx.initTexture(t);
      fx.compile(uiScene, uiCam);
      fx.compile(fxScene, fxCam);
      fx.compile(pbrScene, uiCam);
      fxRendererWarmed = true;
    }
  }
  if (!nextPortrait && agencyRosterBar.offsetHeight > 0) {
    cachedAgBarH = agencyRosterBar.offsetHeight;
  }
  (wallMat.uniforms.uResolution.value as THREE.Vector2).set(w * bgDpr, h * bgDpr);
  (duoSplineMat.uniforms.uResolution.value as THREE.Vector2).set(w * bgDpr, h * bgDpr);
  (agencyFxMat.uniforms.uResolution.value as THREE.Vector2).set(w * uiDpr, h * uiDpr);
  uiCam.aspect = w / Math.max(1, h);
  uiCam.updateProjectionMatrix();
  agencyArchCam.aspect = w / Math.max(1, h);
  agencyArchCam.updateProjectionMatrix();
  bgSmokeCam.aspect = w / Math.max(1, h);
  bgSmokeCam.updateProjectionMatrix();
  fxCam.aspect = w / Math.max(1, h);
  fxCam.updateProjectionMatrix();
  layoutMargins();
  fitAllLoadedSlots();
  if (prevPortrait !== nextPortrait) {
    portraitCamInit = false;
    if (nextPortrait) {
      renderMobileDeck();
      if (dockShown) mobileStageDeck.classList.add('is-visible');
    } else {
      setMobileTalentDrawerOpen(false);
      mobileTalentDrawer.classList.remove('is-available');
      mobileStageDeck.classList.remove('is-visible');
      redrawAllTalentPanels();
    }
  }
  requestAnimationFrame(syncNavPillGlider);
  if (mainLayer) {
    mainLayer.filterArea = new Rectangle(0, 0, w, h);
  }
  syncDockLabels();
  const cu = showcaseFilter.resources.charUniforms.uniforms as {
    uViewport: Float32Array;
    uTexelSize: Float32Array;
  };
  cu.uViewport[0] = w * dpr;
  cu.uViewport[1] = h * dpr;
  cu.uTexelSize[0] = 1 / Math.max(1, w);
  cu.uTexelSize[1] = 1 / Math.max(1, h);
});

// ============================================================================
// 8. MAIN CHOREOGRAPHY LOOP (SOLO, DUO, AGENCY HUB & TALENT STAGES)
// ============================================================================
let introClock = isPortrait ? 10 : 0;
let heroCycleClock = 0;
let lastCountdownSec = -1;
let dockShown = false;
let lastTime = performance.now();
let elapsed = 0;
let mainScanPulse = 0;
let portraitCamInit = false;
let portraitCamX = 0;
let portraitCamY = 0;
let portraitCamScale = 0;
let fpsLowAccum = 0;
let runtimeDowngraded = isLowPowerDevice;
let mobilePerfTier = 0; // 0 = full portrait speed, 1 = adaptive DPR + 30Hz bg, 2 = 30Hz Cubism deform + 60fps zoom render
let mobileFpsLowAccum = 0;
let mobileFrameIdx = 0;
let desktopFrameIdx = 0;
let smoothDesktopDt = 0.0166;
let mobileCubismDtAccumMs = 0;
let lastDuoNotchHidden: boolean | null = null;
let lastDuoNotchPredebut: boolean | null = null;
let lastAgBarHidden: boolean | null = null;
let lastAgBarPredebut: boolean | null = null;
let lastAgBarPortraitVis: boolean | null = null;
let lastAgLive2dShown: boolean | null = null;
let cachedAgBarH = 116;

function easeOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutQuart(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2;
}

function easeInOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function smoothstepJS(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

const STAGE_X = [0.708, 0.315, 0.652, 0.360];
const STAGE_ZOOM = [2.06, 1.24, 1.56, 2.08];
// Shared ground floor (fraction of viewport height) on Stages 1-3 so models reflect true height
const STAGE_FEET_Y = [1.84, 1.24, 1.48, 1.90];
const UI_ANCHOR_X = [0.32, 0.66, 0.34, 0.66];
const UI_ANCHOR_Y = [0.58, 0.60, 0.58, 0.60];

function sampleStageCurve(arr: number[], s: number): number {
  const idx = Math.min(2, Math.floor(s));
  const frac = easeInOutCubic(s - idx);
  return lerp(arr[idx], arr[idx + 1], frac);
}

function tick(now: number): void {
  requestAnimationFrame(tick);
  if (document.hidden) {
    lastTime = now;
    return;
  }
  // True native browser VSync pacing (zero artificial 15.8ms frame drops -> silky smooth on 60Hz, 120Hz, 144Hz, 165Hz!)
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;
  elapsed += dt;

  if (modelReady) {
    introClock += dt;
    talentSummonClock += dt;
    if (introClock > 4.2 && !isHubView()) {
      heroCycleClock += dt;
    }
  }

  if (SITE_CONFIG.phase === 'auto' && activePhase === 'predebut') {
    const autoTargetMs = Date.parse(getActiveDebutTimestamp());
    if (!Number.isFinite(autoTargetMs) || Date.now() >= autoTargetMs) {
      activePhase = 'live';
      transPulse = 0.001;
      syncPhaseUI();
    }
  }

  if (activePhase === 'predebut') {
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec !== lastCountdownSec) {
      lastCountdownSec = nowSec;
      if (isPortrait) {
        if (!isHubView() && targetStage === 1) {
          const cdEl = document.getElementById('m-live-countdown');
          if (cdEl) cdEl.textContent = getCountdownString();
        }
      } else {
        bgTimerLayer.redraw();
        if (isHubView() && targetStage === 1) {
          hubTalentsInfoLayer.redraw();
        } else if (!isHubView() && targetStage === 1) {
          s1PanelLayer.redraw();
        }
      }
    }
  }

  // Theatrical silk-vapor partner cross-swap in DUO mode
  let duoSwapDissolve = 1.0;
  if (duoSwapPhase === 'out') {
    duoSwapTimer += dt / 0.24;
    duoSwapDissolve = 1.0 - easeInOutCubic(Math.min(1, duoSwapTimer));
    if (duoSwapTimer >= 1.0) {
      if (duoPendingIdx !== null) {
        duoActiveIdx = duoPendingIdx;
        duoPendingIdx = null;
      }
      if (primarySlot.model) primarySlot.model.visible = duoActiveIdx === 0;
      if (secondarySlot.model) secondarySlot.model.visible = duoActiveIdx === 1;
      syncStageZeroAccent();
      bgTimerLayer.redraw();
      duoSwitcherRedraw?.();
      redrawAllTalentPanels();
      // Gently start right on the newly chosen partner's name when swapped on Stage 0
      heroCycleClock = 7.75;
      previewFocusInitialized = false;
      duoSwapPhase = 'in';
      duoSwapTimer = 0;
    }
  } else if (duoSwapPhase === 'in') {
    duoSwapTimer += dt / 0.68;
    duoSwapDissolve = easeOutCubic(Math.min(1, duoSwapTimer));
    if (duoSwapTimer >= 1.0) {
      duoSwapPhase = 'idle';
      duoSwapDissolve = 1.0;
    }
  }

  const openingSmokeVeil = 1.0 - easeInOutCubic(introClock / (isHubView() ? 1.12 : 2.20));
  const introSummon = easeOutCubic(introClock / 1.35);
  const swapSummon = easeOutCubic(talentSummonClock / 0.95);
  const summonProgress = Math.min(introSummon, swapSummon, duoSwapDissolve, agencySwapDissolve);

  // In DUO mode, Partner 2 unsummons cleanly into silk-vapor FIRST (1.65s..2.28s) BEFORE Partner 1 & text glide (2.28s..3.63s)
  const isDuoMode = activeMode === 'duo' && !isHubView();
  const morphStart = isDuoMode ? 2.28 : 2.15;
  const glyphAppear = easeOutCubic((introClock - 0.15) / 0.70);
  const morphRaw = (introClock - morphStart) / 1.35;
  const settleT = easeInOutCubic((introClock - morphStart) / 1.35);
  const introLabelVis = glyphAppear * (1.0 - easeOutCubic((introClock - (morphStart - 0.12)) / 0.50));

  // Snappy Heavy-Gravity Agency Monolith Intro (~1.28s total — pure wordmark drop & slam, zero intro subtitle clutter!):
  // 0.00..0.42 (~0.54s): Heavy gravitational free-fall straight into Stage 0 header seat
  // 0.42..1.00: Cast-iron slam recoil + studio impact wash + immediate OVERVIEW bloom
  const agencyIntroPhase = Math.min(1.0, Math.max(0.0, (introClock - 0.04) / 1.28));
  const agencyDropFrac = 0.42;
  const agencyInStage0 = 1.0 - smoothstepJS(0.0, 0.40, smoothStage);
  const agencyAfterSlam = Math.max(0.0, (agencyIntroPhase - agencyDropFrac) / (1.0 - agencyDropFrac));
  const agencyPortalWarp = isHubView()
    ? smoothstepJS(0.04, 0.22, agencyIntroPhase) *
      (1.0 - smoothstepJS(agencyDropFrac - 0.02, agencyDropFrac + 0.14, agencyIntroPhase)) *
      agencyInStage0
    : 0;
  const agencySlamTime = 0.04 + 1.28 * agencyDropFrac;
  const agencyBlastProgress = Math.min(1.0, Math.max(0.0, (introClock - agencySlamTime) / 1.65));
  const agencyImpactHit =
    isHubView() && agencyBlastProgress > 0.001 && agencyBlastProgress < 0.999
      ? (1.0 - agencyBlastProgress) * agencyInStage0
      : 0;
  const s0MetaAppear = isHubView()
    ? easeOutCubic((introClock - 0.56) / 0.52)
    : easeOutCubic((introClock - (isDuoMode ? 2.75 : 2.55)) / 0.85);

  if (bootConfigReady && modelReady && s0MetaAppear > 0.25 && !dockShown) {
    dockShown = true;
    phaseToggleBtn?.classList.add('is-visible');
    topLeftDock.classList.add('is-visible');
    topRightNav.classList.add('is-visible');
    duoNotch.classList.add('is-visible');
    agencyRosterBar.classList.add('is-visible');
    creatorNotch.classList.add('is-visible');
    if (isPortrait) {
      renderMobileDeck();
      mobileStageDeck.classList.add('is-visible');
    }
    requestAnimationFrame(syncNavPillGlider);
  }

  let tabFade = 1.0;
  let tabShiftY = 0.0;
  if (profileTabPhase === 'out') {
    profileTabTimer += dt / 0.15;
    const p = Math.min(1, profileTabTimer);
    tabFade = 1.0 - easeInOutCubic(p);
    tabShiftY = -0.008 * p;
    if (p >= 1) {
      if (pendingProfileTab) {
        profileSubTab = pendingProfileTab;
        pendingProfileTab = null;
      }
      s0MetaLayer.redraw();
      updateHover();
      profileTabPhase = 'in';
      profileTabTimer = 0;
    }
  } else if (profileTabPhase === 'in') {
    profileTabTimer += dt / 0.26;
    const p = Math.min(1, profileTabTimer);
    tabFade = easeOutCubic(p);
    tabShiftY = 0.009 * (1.0 - easeOutCubic(p));
    if (p >= 1) {
      profileTabPhase = 'idle';
      tabFade = 1.0;
      tabShiftY = 0.0;
    }
  }

  let agTabFade = 1.0;
  let agTabShiftY = 0.0;
  if (agencyTabPhase === 'out') {
    agencyTabTimer += dt / 0.15;
    const p = Math.min(1, agencyTabTimer);
    agTabFade = 1.0 - easeInOutCubic(p);
    agTabShiftY = -0.008 * p;
    if (p >= 1) {
      if (pendingAgencyTab) {
        agencyHubSubTab = pendingAgencyTab;
        pendingAgencyTab = null;
      }
      hubTalentsInfoLayer.redraw();
      updateHover();
      agencyTabPhase = 'in';
      agencyTabTimer = 0;
    }
  } else if (agencyTabPhase === 'in') {
    agencyTabTimer += dt / 0.26;
    const p = Math.min(1, agencyTabTimer);
    agTabFade = easeOutCubic(p);
    agTabShiftY = 0.009 * (1.0 - easeOutCubic(p));
    if (p >= 1) {
      agencyTabPhase = 'idle';
      agTabFade = 1.0;
      agTabShiftY = 0.0;
    }
  }

  const prevSmoothStage = smoothStage;
  smoothStage += (targetStage - smoothStage) * (1 - Math.exp(-dt * (isPortrait ? 9.5 : 7.4)));
  const stageVel = isPortrait ? 0 : (smoothStage - prevSmoothStage) / Math.max(dt, 0.001);
  const airPressure = isPortrait ? 0 : THREE.MathUtils.clamp(Math.abs(stageVel) * 0.28, 0, 1);
  // Lock head/body wind push to 0 on phone and inside Agency Hub Stage 1 so model never jerks on scroll
  liveWindPush = isPortrait || isHubView() ? 0 : THREE.MathUtils.clamp(stageVel * 0.22, -1, 1);

  transPulse = Math.min(1.0, transPulse + dt * 1.55);
  closeupMorphVeil = Math.max(0, closeupMorphVeil - dt * 2.0);
  closeupCancelWave = Math.max(0, closeupCancelWave - dt * 2.2);
  mainScanPulse = Math.max(0, mainScanPulse - dt * 2.4);

  // Automatic 60 FPS protector for mid-tier desktops AND adaptive mobile GPU/CPU governor for ultra-heavy rigs
  if (!isPortrait && modelReady) {
    desktopFrameIdx++;
    smoothDesktopDt += (dt - smoothDesktopDt) * 0.08;
  }
  if (!isPortrait && !runtimeDowngraded && modelReady && introClock > 3.5) {
    if (dt > 0.023) {
      fpsLowAccum += dt;
      if (fpsLowAccum > 1.5) {
        runtimeDowngraded = true;
        adaptiveQuality = 0.0;
        wallMat.uniforms.uQuality.value = 0.0;
        bgDpr = Math.min(bgDpr, 0.78);
        renderer.setPixelRatio(bgDpr);
        bgSmokeInstanced.count = 3;
      }
    } else {
      fpsLowAccum = Math.max(0, fpsLowAccum - dt * 0.5);
    }
  } else if (isPortrait && modelReady) {
    mobileFrameIdx++;
    // Only engage progressive fallback if a weaker GPU genuinely stays under ~34 FPS (>29ms/frame)
    if (dt > 0.029) {
      mobileFpsLowAccum += dt;
      if (mobilePerfTier === 0 && mobileFpsLowAccum > 0.65) {
        mobilePerfTier = 1;
        mobileFpsLowAccum = 0;
        bgDpr = Math.min(bgDpr, 0.45);
        renderer.setPixelRatio(bgDpr);
        syncActiveLive2dResolution();
      } else if (mobilePerfTier === 1 && mobileFpsLowAccum > 0.85) {
        mobilePerfTier = 2;
        mobileFpsLowAccum = 0;
      }
    } else {
      mobileFpsLowAccum = Math.max(0, mobileFpsLowAccum - dt * 0.5);
    }
  }

  const boltFxDist = fxCam.position.z - 0.2;
  const boltFxHalfH = Math.tan(THREE.MathUtils.degToRad(fxCam.fov * 0.5)) * boltFxDist;
  const boltFxHalfW = boltFxHalfH * fxCam.aspect;
  for (let i = activeSpellBolts.length - 1; i >= 0; i--) {
    const b = activeSpellBolts[i];
    // Continuously home onto the main model's live expression focal coordinates as she moves/zooms
    const [liveU, liveV] = getMainExpressionTargetUv(b.slot, b.expId);
    b.endX = (liveU * 2 - 1) * boltFxHalfW;
    b.endY = (1 - liveV * 2) * boltFxHalfH;
    b.progress = Math.min(1, b.progress + dt * 2.70);
    const t = easeInOutCubic(b.progress);

    const px = lerp(b.startX, b.endX, t);
    const py = lerp(b.startY, b.endY, t) + Math.sin(t * Math.PI) * b.arcH;

    const dtEps = 0.02;
    const tNext = Math.min(1, t + dtEps);
    const nx = lerp(b.startX, b.endX, tNext);
    const ny = lerp(b.startY, b.endY, tNext) + Math.sin(tNext * Math.PI) * b.arcH;
    const angle = Math.atan2(ny - py, nx - px);

    const stretch = smoothstepJS(0.08, 0.46, b.progress);
    const sx = lerp(0.45, 1.06, stretch);
    const sy = lerp(1.18, 0.94, stretch);
    b.mesh.scale.set(sx, sy, 1);

    const tipOffset = 0.22 * sx;
    b.mesh.position.set(px - Math.cos(angle) * tipOffset, py - Math.sin(angle) * tipOffset, 0.2);
    b.mesh.rotation.z = angle;
    b.mat.uniforms.uTime.value = elapsed;
    b.mat.uniforms.uProgress.value = b.progress;
    (b.mat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
    (b.mat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

    if (b.progress >= 1.0) {
      activateExpressionWithLimit(b.slot, b.expId);
      if (isPortrait) mainScanPulse = 1.0;
      s1PanelLayer.redraw();

      fxScene.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mat.dispose();
      activeSpellBolts.splice(i, 1);
    }
  }

  const targetSil = activePhase === 'predebut' ? 1.0 : 0.0;
  smoothSilhouette += (targetSil - smoothSilhouette) * (1 - Math.exp(-dt * 3.5));

  const theme = STAGE_THEMES[targetStage];
  const colorDamp = 1 - Math.exp(-dt * 2.5);
  curAccentA.lerp(theme.a, colorDamp);
  curAccentB.lerp(theme.b, colorDamp);
  if (isPortrait) {
    const hexA = `#${theme.a.getHexString()}`;
    const hexB = `#${theme.b.getHexString()}`;
    if (topRightNav.dataset.accA !== hexA) {
      topRightNav.dataset.accA = hexA;
      topRightNav.style.setProperty('--nav-acc-a', hexA);
      mobileStageDeck.style.setProperty('--m-acc-a', hexA);
      mobileTalentDrawer.style.setProperty('--m-acc-a', hexA);
    }
    if (topRightNav.dataset.accB !== hexB) {
      topRightNav.dataset.accB = hexB;
      topRightNav.style.setProperty('--nav-acc-b', hexB);
      mobileStageDeck.style.setProperty('--m-acc-b', hexB);
      mobileTalentDrawer.style.setProperty('--m-acc-b', hexB);
    }
  }

  const camWorldY = -smoothStage * SECTION_STEP_Y;
  const slamCamThud =
    !isPortrait && isHubView() && agencyIntroPhase >= agencyDropFrac && agencyIntroPhase < 0.98
      ? -Math.sin(agencyAfterSlam * 42.0) * Math.exp(-agencyAfterSlam * 11.5) * 0.055 * agencyInStage0
      : 0;
  uiCam.position.y = camWorldY + slamCamThud;
  uiCam.rotation.x = isPortrait ? 0 : THREE.MathUtils.clamp(-stageVel * 0.025, -0.08, 0.08);
  const targetFov = isPortrait ? BASE_FOV : BASE_FOV + airPressure * 4.2;
  if (Math.abs(uiCam.fov - targetFov) > 0.01) {
    uiCam.fov += (targetFov - uiCam.fov) * (1 - Math.exp(-dt * 8.0));
    uiCam.updateProjectionMatrix();
  }

  const uiAnchorX = sampleStageCurve(UI_ANCHOR_X, smoothStage);
  const uiAnchorY = sampleStageCurve(UI_ANCHOR_Y, smoothStage);

  let curX = isHubView() && (targetStage === 1 || hubStageVis[1] > 0.05) ? 0.748 : 0.50;
  let curY = isHubView() && (targetStage === 1 || hubStageVis[1] > 0.05) ? 0.44 : 0.50;
  let showAgencyLiveModel = false;

  let hubStageFizzle = 1.0;
  if (isHubView()) {
    hubStageFizzle = smoothstepJS(0.10, 0.90, hubStageVis[1]);
    showAgencyLiveModel = (isPortrait ? targetStage === 1 : hubStageFizzle > 0.01) && Boolean(primarySlot.model);
    if (primarySlot.model && mainLayer) {
      if (showAgencyLiveModel) {
        const H = window.innerHeight;
        const W = window.innerWidth;
        const wideDamp = primarySlot.widthAspect > 1.02 ? Math.max(0.82, 1.02 / primarySlot.widthAspect) : 1.0;
        let agX: number;
        let agModelY: number;
        let agZoom: number;
        if (isPortrait) {
          const pAspect = W / Math.max(1, H);
          const mScale = THREE.MathUtils.clamp(SITE_CONFIG.mobile?.modelScale ?? 1.0, 0.85, 1.25);
          const mOffY = THREE.MathUtils.clamp(SITE_CONFIG.mobile?.modelOffsetY ?? 0, -0.12, 0.12);
          const aspectZoomComp = pAspect > 0.62 ? 1.24 : pAspect > 0.50 ? 1.32 : 1.42;
          agZoom = aspectZoomComp * wideDamp * mScale;
          agX = 0.50;
          const baseTopFrac = (pAspect > 0.50 ? 0.088 : 0.078) + mOffY;
          const summonLiftPx = (1.0 - easeOutCubic(Math.min(1, talentSummonClock / 0.42))) * 14;
          const agScalePx = primarySlot.baseScale * agZoom;
          agModelY = getSlotModelYForHead(primarySlot, H * baseTopFrac, agScalePx) + summonLiftPx;
        } else {
          agZoom = 1.98 * wideDamp;
          agX = Math.min(0.788, 0.748 + (1.0 - wideDamp) * 0.10);
          // Strictly stationary in Y during Agency Hub Stage 1 — head top locked cleanly to 14% from top regardless of rig padding!
          const agScalePx = primarySlot.baseScale * agZoom;
          agModelY = getSlotModelYForHead(primarySlot, H * 0.14, agScalePx);
        }
        if (!primarySlot.model.visible) {
          primarySlot.applyOverridesNow?.();
        }
        const agScalePx = primarySlot.baseScale * agZoom;
        primarySlot.model.position.set(getSlotModelX(primarySlot, W * agX, agScalePx), agModelY);
        primarySlot.model.scale.set(agScalePx);
        primarySlot.model.alpha = 1.0;
        primarySlot.model.visible = true;
        mainLayer.visible = true;
        if (lastAgLive2dShown !== true) {
          lastAgLive2dShown = true;
          live2dCanvas.style.display = 'block';
          live2dCanvas.style.opacity = '1';
        }
        curX = agX;
        curY = getSlotVisualCenterYFrac(primarySlot, agModelY, agScalePx, H);
      } else {
        primarySlot.model.visible = false;
        mainLayer.visible = false;
        if (lastAgLive2dShown !== false) {
          lastAgLive2dShown = false;
          live2dCanvas.style.display = 'none';
        }
      }
    }
  } else {
    lastAgLive2dShown = null;
    const activeStageSlot =
      activeMode === 'duo' && duoActiveIdx === 1 && secondarySlot.model ? secondarySlot : primarySlot;

    const H = window.innerHeight;
    const W = window.innerWidth;
    const refW = Math.min(W, H * 1.88);
    // Exact boundary at morphStart + 1.35 (3.63s) where settleT === 1.0 so the handoff is bit-for-bit continuous!
    const inDuoTwinIntro = activeMode === 'duo' && introClock < morphStart + 1.35 && Boolean(primarySlot.model && secondarySlot.model);

    if (inDuoTwinIntro && primarySlot.model && secondarySlot.model) {
      // Symmetrical Twin-Flank DUO Intro:
      // 0.00..1.65s: Partner 1 (left) & Partner 2 (right) flank the centered title
      // 1.65..2.28s: Partner 2 cleanly silk-vapor UNSUMMONS first (disabling 2nd Cubism model before motion!)
      // 2.28..3.63s: Partner 1 glides smoothly into her EXACT framed Stage 0 seat (zero snap on any aspect ratio!)
      const wD1 = primarySlot.widthAspect > 1.02 ? Math.max(0.82, 1.02 / primarySlot.widthAspect) : 1.0;
      const wD2 = secondarySlot.widthAspect > 1.02 ? Math.max(0.82, 1.02 / secondarySlot.widthAspect) : 1.0;

      const s0Zoom1 = (isPortrait ? 1.32 : STAGE_ZOOM[0]) * wD1;
      const s0Scale1 = primarySlot.baseScale * s0Zoom1;
      const s0Y1 = getSlotModelYForHead(primarySlot, H * (isPortrait ? 0.085 : 0.075), s0Scale1);
      const s0X1 = isPortrait ? 0.5 : Math.min(0.768, STAGE_X[0] + (1.0 - wD1) * 0.16);

      const introZ1 = (isPortrait ? 1.38 : 2.12) * wD1;
      const introScale1 = primarySlot.baseScale * introZ1;
      const introY1 = getSlotModelYForHead(primarySlot, H * 0.075, introScale1);
      const p1X = lerp(isPortrait ? 0.28 : 0.24, s0X1, settleT);
      const p1Y = lerp(introY1, s0Y1, settleT);
      const p1Z = lerp(introZ1, s0Zoom1, settleT);
      const p1ScalePx = primarySlot.baseScale * p1Z;
      const p1FramedX = getSlotModelX(primarySlot, isPortrait ? W * p1X : W * 0.5 + (p1X - 0.5) * refW, p1ScalePx);

      primarySlot.model.visible = true;
      primarySlot.model.alpha = 1.0;
      primarySlot.model.position.set(p1FramedX, p1Y);
      primarySlot.model.scale.set(p1ScalePx);

      // Partner 2 unsummons via silk-vapor FIRST (1.65s -> 2.28s), BEFORE Partner 1 slides across!
      const p2ExitT = smoothstepJS(1.65, 2.28, introClock);
      const p2Dissolve = 1.0 - p2ExitT;
      if (p2Dissolve > 0.01) {
        const introZ2 = (isPortrait ? 1.38 : 2.12) * wD2;
        const introScale2 = secondarySlot.baseScale * introZ2;
        const introY2 = getSlotModelYForHead(secondarySlot, H * 0.075, introScale2);
        const p2FramedX = getSlotModelX(secondarySlot, isPortrait ? W * 0.72 : W * 0.5 + (0.76 - 0.5) * refW, introScale2);
        secondarySlot.model.visible = true;
        secondarySlot.model.alpha = 1.0;
        secondarySlot.model.position.set(p2FramedX, introY2);
        secondarySlot.model.scale.set(introScale2);

        if (p2ExitT > 0.005) {
          if (secondarySlot.model.filters?.length !== 1 || secondarySlot.model.filters[0] !== duoP2ExitFilter) {
            secondarySlot.model.filters = [duoP2ExitFilter];
          }
          const p2u = duoP2ExitFilter.resources.charUniforms.uniforms as {
            uTime: number;
            uDissolve: number;
            uSilhouette: number;
            uRimColor: Float32Array;
            uAmbientColor: Float32Array;
          };
          p2u.uTime = elapsed;
          p2u.uDissolve = p2Dissolve;
          p2u.uSilhouette = smoothSilhouette;
          p2u.uRimColor[0] = curAccentB.r;
          p2u.uRimColor[1] = curAccentB.g;
          p2u.uRimColor[2] = curAccentB.b;
          p2u.uAmbientColor[0] = 0.07;
          p2u.uAmbientColor[1] = 0.07;
          p2u.uAmbientColor[2] = 0.10;
        }
      } else {
        if (secondarySlot.model.filters?.length) secondarySlot.model.filters = [];
        secondarySlot.model.visible = false;
      }

      curX = lerp(0.50, p1X, settleT);
      curY = 0.45;
    } else if (activeStageSlot.model) {
      if (activeMode === 'duo') {
        if (primarySlot.model) {
          primarySlot.model.visible = duoActiveIdx === 0;
          primarySlot.model.alpha = 1.0;
        }
        if (secondarySlot.model) {
          if (secondarySlot.model.filters?.length) secondarySlot.model.filters = [];
          secondarySlot.model.visible = duoActiveIdx === 1;
          secondarySlot.model.alpha = 1.0;
        }
      }

      const wideDamp = activeStageSlot.widthAspect > 1.02 ? Math.max(0.82, 1.02 / activeStageSlot.widthAspect) : 1.0;
      const heightRatio = THREE.MathUtils.clamp(activeStageSlot.heightCm / 160, 0.88, 1.12);

      if (isPortrait) {
        // Vertical / Phone framing with unified smooth camera spring (eliminates double-easing & curved zoom wobble!)
        const allowMobileZoom = SITE_CONFIG.mobile?.expressionZoom !== false;
        const portraitOnFormExp =
          allowMobileZoom &&
          !isHubView() &&
          targetStage === 1 &&
          activePhase === 'live' &&
          activeStageSlot.activeExpSet.size > 0;

        const pAspect = W / Math.max(1, H);
        const mScale = THREE.MathUtils.clamp(SITE_CONFIG.mobile?.modelScale ?? 1.0, 0.85, 1.25);
        const mOffY = THREE.MathUtils.clamp(SITE_CONFIG.mobile?.modelOffsetY ?? 0, -0.12, 0.12);
        const aspectZoomComp = pAspect > 0.62 ? 1.24 : pAspect > 0.50 ? 1.32 : 1.42;
        const basePZ = (activeMode === 'agency' && isHubView() ? 1.18 : aspectZoomComp) * wideDamp * mScale;
        const restScale = activeStageSlot.baseScale * basePZ;
        const baseTopFrac = (pAspect > 0.50 ? 0.072 : 0.062) + mOffY;
        const restX = getSlotModelX(activeStageSlot, W * 0.5, restScale);
        const restY = getSlotModelYForHead(activeStageSlot, H * baseTopFrac, restScale);

        let targetX = restX;
        let targetY = restY;
        let targetScale = restScale;

        if (portraitOnFormExp) {
          let targetId = activeStageSlot.lastToggledExpId;
          if (!targetId || !activeStageSlot.activeExpSet.has(targetId)) {
            for (const id of activeStageSlot.activeExpSet) targetId = id;
          }
          if (targetId && !activeStageSlot.expRegionMap.has(targetId)) {
            activeStageSlot.ensureExpRegion?.(targetId);
          }
          const reg = activeStageSlot.expRegionMap.get(targetId) ?? {
            lx0: -220,
            ly0: -340,
            lx1: 220,
            ly1: 60,
            cxLocal: 0,
            cyLocal: -220,
            spanLocal: 320,
            area: 440 * 400
          };

          // Calibrated close-up zoom (-10% gentler framing: 1.75x..2.48x) centered cleanly in the upper showcase
          const targetScreenX = W * 0.50;
          const targetScreenY = H * 0.265;
          targetScale = Math.min(
            activeStageSlot.baseScale * 2.48,
            Math.max(activeStageSlot.baseScale * 1.75, (W * 0.65) / Math.max(205, reg.spanLocal))
          );
          targetX = targetScreenX - reg.cxLocal * targetScale;
          targetY = targetScreenY - reg.cyLocal * targetScale;
        }

        if (!portraitCamInit || portraitCamScale <= 0) {
          portraitCamX = targetX;
          portraitCamY = targetY;
          portraitCamScale = targetScale;
          portraitCamInit = true;
        } else {
          // Single-stage exponential camera glide in log-scale space -> straight-line focal zoom with zero stutter or arc wobble!
          const camDamp = 1 - Math.exp(-dt * 8.5);
          portraitCamScale *= Math.pow(targetScale / Math.max(1e-5, portraitCamScale), camDamp);
          portraitCamX += (targetX - portraitCamX) * camDamp;
          portraitCamY += (targetY - portraitCamY) * camDamp;
        }

        const summonLiftPx = (1.0 - easeOutCubic(Math.min(1, talentSummonClock / 0.45))) * 14;
        curX = THREE.MathUtils.clamp(portraitCamX / Math.max(1, W), 0.15, 0.85);
        curY = getSlotVisualCenterYFrac(activeStageSlot, portraitCamY + summonLiftPx, portraitCamScale, H);
        activeStageSlot.model.position.set(portraitCamX, portraitCamY + summonLiftPx);
        activeStageSlot.model.scale.set(portraitCamScale);
      } else {
        const s0Zoom = STAGE_ZOOM[0] * wideDamp;
        const s0ScalePx = activeStageSlot.baseScale * s0Zoom;
        const s0ModelY = getSlotModelYForHead(activeStageSlot, H * 0.075, s0ScalePx);
        const s0X = Math.min(0.768, STAGE_X[0] + (1.0 - wideDamp) * 0.16);

        const sLaterZoom = sampleStageCurve(STAGE_ZOOM, smoothStage) * heightRatio * (smoothStage < 2.2 ? wideDamp : 1.0);
        const sLaterScalePx = activeStageSlot.baseScale * sLaterZoom;
        const sLaterFeetY = sampleStageCurve(STAGE_FEET_Y, smoothStage);
        const sLaterModelY = getSlotModelYForFeet(activeStageSlot, H * sLaterFeetY, H * 0.068, sLaterScalePx);

        const s0ToLater = smoothstepJS(0.0, 0.92, smoothStage);
        const settledZoom = lerp(s0Zoom, sLaterZoom, s0ToLater);
        const settledModelY = lerp(s0ModelY, sLaterModelY, s0ToLater);
        const settledX = lerp(s0X, sampleStageCurve(STAGE_X, smoothStage), s0ToLater);

        const introZoom = 2.65 * wideDamp;
        const introScalePx = activeStageSlot.baseScale * introZoom;
        const introModelY = getSlotModelYForHead(activeStageSlot, H * 0.05, introScalePx);

        curX = lerp(0.62, settledX, settleT);
        const finalZoom = lerp(introZoom, settledZoom, settleT);
        const baseScalePx = activeStageSlot.baseScale * finalZoom;
        const finalModelY = lerp(introModelY, settledModelY, settleT) - stageVel * H * 0.007;
        curY = getSlotVisualCenterYFrac(activeStageSlot, finalModelY, baseScalePx, H);

        // On ultrawide monitors (>16:9), keep model locked cleanly beside the centered 16:9 stage frame
        const baseFramedX = getSlotModelX(activeStageSlot, W * 0.5 + (curX - 0.5) * refW, baseScalePx);

        // Smooth in-place optical expression zoom on Desktop Stage 1 (single main model — never flings off-stage!)
        const deskOnFormExp =
          !isHubView() &&
          targetStage === 1 &&
          activePhase === 'live' &&
          activeStageSlot.activeExpSet.size > 0 &&
          Math.abs(smoothStage - 1.0) < 0.38;
        deskExpZoomBlend +=
          ((deskOnFormExp ? 1.0 : 0.0) - deskExpZoomBlend) *
          (1 - Math.exp(-dt * (deskOnFormExp ? 5.2 : 6.8)));

        if (deskOnFormExp) {
          let targetId = activeStageSlot.lastToggledExpId;
          if (!targetId || !activeStageSlot.activeExpSet.has(targetId)) {
            for (const id of activeStageSlot.activeExpSet) targetId = id;
          }
          if (targetId && !activeStageSlot.expRegionMap.has(targetId)) {
            activeStageSlot.ensureExpRegion?.(targetId);
          }
          const reg = activeStageSlot.expRegionMap.get(targetId) ?? {
            lx0: -220,
            ly0: -340,
            lx1: 220,
            ly1: 60,
            cxLocal: 0,
            cyLocal: -220,
            spanLocal: 320,
            area: 440 * 400
          };
          if (!deskFocusInit || deskExpZoomBlend < 0.02) {
            deskFocusLX = reg.cxLocal;
            deskFocusLY = reg.cyLocal;
            deskFocusSpan = reg.spanLocal;
            deskFocusInit = true;
          } else {
            const fd = 1 - Math.exp(-dt * 6.0);
            deskFocusLX += (reg.cxLocal - deskFocusLX) * fd;
            deskFocusLY += (reg.cyLocal - deskFocusLY) * fd;
            deskFocusSpan += (reg.spanLocal - deskFocusSpan) * fd;
          }
        }

        if (deskExpZoomBlend > 0.002) {
          // Deep, dramatic close-up zoom (2.38x..3.45x) centered right in her Stage 1 left-side showcase slot (STAGE_X[1] = 0.315)
          const targetZoomFactor = THREE.MathUtils.clamp((H * 0.78) / Math.max(185, deskFocusSpan), 2.38, 3.45);
          const targetZoomScale = activeStageSlot.baseScale * targetZoomFactor;
          const blendedScale = Math.exp(
            lerp(Math.log(Math.max(1e-5, baseScalePx)), Math.log(Math.max(1e-5, targetZoomScale)), deskExpZoomBlend)
          );
          const focalScreenX = W * 0.5 + (STAGE_X[1] - 0.5) * refW;
          const focalScreenY = H * 0.48;
          const zoomAnchorX = focalScreenX - deskFocusLX * blendedScale;
          const zoomAnchorY = focalScreenY - deskFocusLY * blendedScale;
          const posX = lerp(baseFramedX, zoomAnchorX, deskExpZoomBlend);
          const posY = lerp(finalModelY, zoomAnchorY, deskExpZoomBlend);
          activeStageSlot.model.position.set(posX, posY);
          activeStageSlot.model.scale.set(blendedScale);
          curX = THREE.MathUtils.clamp(posX / Math.max(1, W), 0.14, 0.86);
          curY = THREE.MathUtils.clamp(posY / Math.max(1, H), 0.12, 0.88);
        } else {
          deskFocusInit = false;
          activeStageSlot.model.position.set(baseFramedX, finalModelY);
          activeStageSlot.model.scale.set(baseScalePx);
        }
      }
    }
  }

  let targetAudio = 0;
  const modalOpen = !videoModal.hidden;
  if ((activeAudioEl || modalOpen) && analyser) {
    analyser.getByteFrequencyData(freqBins);
    let sum = 0;
    for (let i = 2; i <= 20; i++) sum += (freqBins[i] ?? 0) / 255;
    targetAudio = Math.min(1, (sum / 18) * 2.4);
  }
  if (targetAudio < 0.01 && cueTimer > 0) {
    cueTimer = Math.max(0, cueTimer - dt);
    targetAudio = Math.max(0, Math.sin(elapsed * 12.0)) * (0.45 + 0.55 * Math.sin(elapsed * 3.4));
    if (cueTimer === 0 && activeCueId) {
      activeCueId = '';
      s2PanelLayer.redraw();
      if (isPortrait) renderMobileDeck();
    }
  } else if (targetAudio < 0.01 && modalOpen) {
    targetAudio = 0.32 + 0.18 * Math.sin(elapsed * 2.8) + 0.12 * Math.cos(elapsed * 5.1);
  }
  currentMouthOpen += (targetAudio - currentMouthOpen) * Math.min(1, dt * 18);

  const cu = showcaseFilter.resources.charUniforms.uniforms as {
    uViewport: Float32Array;
    uUiVeilRect: Float32Array;
    uUiVeilStrength: number;
    uTime: number;
    uDissolve: number;
    uSilhouette: number;
    uTransPulse: number;
    uScanPulse: number;
    uScanRect: Float32Array;
    uImpactVeil: number;
    uCancelWave: number;
    uImpactCenter: Float32Array;
    uAccentB: Float32Array;
    uRimColor: Float32Array;
    uAmbientColor: Float32Array;
    uLightDir: Float32Array;
  };
  cu.uViewport[0] = window.innerWidth * dpr;
  cu.uViewport[1] = window.innerHeight * dpr;
  cu.uTime = elapsed;
  cu.uDissolve = isHubView() ? Math.min(summonProgress, hubStageFizzle) : summonProgress;
  cu.uSilhouette = smoothSilhouette;
  cu.uTransPulse = isPortrait ? 1.0 : transPulse;
  cu.uScanPulse = 0;
  cu.uImpactVeil = isPortrait ? 0 : closeupMorphVeil;
  cu.uCancelWave = isPortrait ? 0 : closeupCancelWave;
  cu.uImpactCenter[0] = mainImpactCenterU;
  cu.uImpactCenter[1] = mainImpactCenterV;
  cu.uAccentB[0] = curAccentB.r;
  cu.uAccentB[1] = curAccentB.g;
  cu.uAccentB[2] = curAccentB.b;

  // Screen-space atmospheric veil strapped strictly to each settled text column (lower half band on portrait!)
  const inDuoCenterPhase = activeMode === 'duo' && !isHubView() && introClock < 2.25;
  const uiOnLeft = isHubView() || targetStage === 0 || targetStage === 2;
  const stageDist = Math.abs(smoothStage - targetStage);
  const veilStability = inDuoCenterPhase ? 1.0 : 1.0 - smoothstepJS(0.05, 0.34, stageDist);
  if (isPortrait) {
    cu.uUiVeilRect[0] = 0.0;
    cu.uUiVeilRect[1] = portraitPanelTopNorm;
    cu.uUiVeilRect[2] = 1.0;
    cu.uUiVeilRect[3] = 0.99;
    cu.uUiVeilStrength = (isHubView() ? hubStageVis[1] : s0MetaAppear) * veilStability * 0.94;
  } else {
    const veilTargetX0 = inDuoCenterPhase ? 0.34 : uiOnLeft ? 0.0 : 0.56;
    const veilTargetX1 = inDuoCenterPhase ? 0.66 : uiOnLeft ? 0.475 : 1.0;
    cu.uUiVeilRect[0] = veilTargetX0;
    cu.uUiVeilRect[1] = isHubView() ? 0.24 : 0.10;
    cu.uUiVeilRect[2] = veilTargetX1;
    cu.uUiVeilRect[3] = 0.92;
    cu.uUiVeilStrength = inDuoCenterPhase
      ? 0.75 * (1.0 - smoothSilhouette * 0.5)
      : (isHubView() ? hubStageVis[1] : s0MetaAppear) * veilStability * (1.0 - smoothSilhouette * 0.65);
  }

  cu.uRimColor[0] = curAccentA.r;
  cu.uRimColor[1] = curAccentA.g;
  cu.uRimColor[2] = curAccentA.b;
  cu.uAmbientColor[0] += (theme.amb[0] - cu.uAmbientColor[0]) * colorDamp;
  cu.uAmbientColor[1] += (theme.amb[1] - cu.uAmbientColor[1]) * colorDamp;
  cu.uAmbientColor[2] += (theme.amb[2] - cu.uAmbientColor[2]) * colorDamp;
  cu.uLightDir[0] += (theme.dir[0] - cu.uLightDir[0]) * colorDamp;
  cu.uLightDir[1] += (theme.dir[1] - cu.uLightDir[1]) * colorDamp;

  const teaserProximity = Math.max(0, 1.0 - Math.abs(smoothStage - 1.0));
  const teaserFocus = THREE.MathUtils.smoothstep(teaserProximity, 0.12, 0.88);
  const bgTimerBlur = isPortrait ? 0 : teaserFocus;
  const bgTimerAlpha = isPortrait ? 0 : smoothSilhouette * s0MetaAppear * lerp(0.14, 0.035, teaserFocus);

  wallMat.uniforms.uTime.value = elapsed;
  wallMat.uniforms.uStage.value = smoothStage;
  wallMat.uniforms.uStageVel.value = isPortrait ? 0 : stageVel;
  wallMat.uniforms.uAirPressure.value = isPortrait ? 0 : airPressure;
  wallMat.uniforms.uTransPulse.value = isPortrait ? 1.0 : transPulse;
  // Pin the Agency slam impact light streak directly to the wordmark's exact landing seat (never starts at screen center!)
  const halfHWall = Math.tan(THREE.MathUtils.degToRad(BASE_FOV * 0.5)) * uiCam.position.z;
  const hubFullHWall = Math.min(halfHWall * 1.54, (halfHWall * uiCam.aspect * 1.72) / (1680 / 1140));
  const landingYWall = hubOverviewMesh.position.y + hubFullHWall * (0.5 - 190 / 1140);
  const portalPivotY = THREE.MathUtils.clamp(((landingYWall - uiCam.position.y) / Math.max(0.001, halfHWall)) * 0.5, -0.45, 0.45);
  wallMat.uniforms.uPortalWarp.value = agencyPortalWarp;
  wallMat.uniforms.uPortalHit.value = agencyImpactHit;
  (wallMat.uniforms.uPortalPivot.value as THREE.Vector2).set(0.0, portalPivotY);
  wallMat.uniforms.uIsDuo.value = activeMode === 'duo' && !isHubView() ? 1.0 : 0.0;
  wallMat.uniforms.uIsAgency.value = activeMode === 'agency' ? 1.0 : 0.0;
  wallMat.uniforms.uAudioLevel.value = currentMouthOpen;

  // Smooth pointer uniform for architectural fluted glass & 3D louvers
  const pX = THREE.MathUtils.clamp(pointerNDC.x, -1, 1);
  const pY = THREE.MathUtils.clamp(pointerNDC.y, -1, 1);
  const wallPtr = wallMat.uniforms.uPointer.value as THREE.Vector2;
  wallPtr.x += (pX - wallPtr.x) * (1 - Math.exp(-dt * 4.5));
  wallPtr.y += (pY - wallPtr.y) * (1 - Math.exp(-dt * 4.5));

  wallMat.uniforms.uSiteReady.value = s0MetaAppear;
  wallMat.uniforms.uBgTimerAlpha.value = bgTimerAlpha;
  wallMat.uniforms.uBgTimerBlur.value = bgTimerBlur;
  (wallMat.uniforms.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
  (wallMat.uniforms.uUiAnchor.value as THREE.Vector2).set(uiAnchorX, uiAnchorY);
  (wallMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
  (wallMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

  if (isHubView()) {
    for (let idx = 0; idx < 4; idx++) {
      const dist = Math.abs(smoothStage - idx);
      const vis = s0MetaAppear * Math.pow(Math.max(0, 1.0 - dist * 1.25), 1.15);
      hubStageVis[idx] = vis;
    }
  }

  // State-diffed DOM visibility sync (zero per-frame style writes or forced offsetWidth/offsetHeight layout thrashing!)
  const nextDuoHidden = !(activeMode === 'duo' && !isHubView());
  const isPredebutNow = activePhase === 'predebut';
  if (lastDuoNotchHidden !== nextDuoHidden) {
    lastDuoNotchHidden = nextDuoHidden;
    duoNotch.hidden = nextDuoHidden;
  }
  if (lastDuoNotchPredebut !== isPredebutNow) {
    lastDuoNotchPredebut = isPredebutNow;
    duoNotch.classList.toggle('is-predebut', isPredebutNow);
  }

  const agBarOpacity = isHubView() ? (isPortrait ? (targetStage === 1 ? 1 : 0) : smoothstepJS(0.08, 0.85, hubStageVis[1])) : 0;
  const showAgBar = agBarOpacity > 0.01;
  if (showAgBar && agencyRosterBar.childElementCount === 0) {
    hubRosterRedraw();
  }
  if (lastAgBarHidden !== !showAgBar) {
    lastAgBarHidden = !showAgBar;
    agencyRosterBar.hidden = !showAgBar;
  }
  if (lastAgBarPredebut !== isPredebutNow) {
    lastAgBarPredebut = isPredebutNow;
    agencyRosterBar.classList.toggle('is-predebut', isPredebutNow);
  }

  if (isPortrait) {
    // Fixed CSS-positioned roster strip on phones: ZERO offsetWidth/offsetHeight reads, ZERO per-frame transform writes!
    if (lastAgBarPortraitVis !== showAgBar) {
      lastAgBarPortraitVis = showAgBar;
      agencyRosterBar.style.opacity = showAgBar ? '1' : '0';
      agencyRosterBar.style.pointerEvents = showAgBar ? 'auto' : 'none';
    }
    hubUiGroup.visible = false;
    talentUiGroup.visible = false;
  } else {
    lastAgBarPortraitVis = null;
    // Update Autonomous Full-Frame 3D Obsidian Silk-Waves for AGENCY (Desktop only)
    const agencyArchActive = activeMode === 'agency';
    agencyArchMat.uniforms.uVis.value = agencyArchActive ? Math.max(s0MetaAppear, agencyIntroPhase * 0.90) : 0.0;
    if (agencyArchActive) {
      agencyArchMat.uniforms.uTime.value = elapsed;
      agencyArchMat.uniforms.uStage.value = smoothStage;
      agencyArchMat.uniforms.uAudioLevel.value = currentMouthOpen;

      const targetFX = isHubView()
        ? sampleStageCurve(ARCH_FOCUS_X, smoothStage)
        : (curX - 0.5) * 4.2;
      const targetFZ = isHubView()
        ? sampleStageCurve(ARCH_FOCUS_Z, smoothStage)
        : -3.6;
      const focusDamp = 1 - Math.exp(-dt * 1.8);
      smoothArchFX += (targetFX - smoothArchFX) * focusDamp;
      smoothArchFZ += (targetFZ - smoothArchFZ) * focusDamp;
      (agencyArchMat.uniforms.uFocusXZ.value as THREE.Vector2).set(smoothArchFX, smoothArchFZ);

      (agencyArchMat.uniforms.uColA.value as THREE.Color).copy(curAccentA);
      (agencyArchMat.uniforms.uColB.value as THREE.Color).copy(curAccentB);

      // Slow autonomous breathing camera pan across sections (completely decoupled from mouse!)
      agencyArchCam.position.x = Math.sin(elapsed * 0.12 + smoothStage * 0.85) * 0.45 + smoothArchFX * 0.08;
      agencyArchCam.position.y = 2.25 - smoothStage * 0.06 + Math.cos(elapsed * 0.10) * 0.08;
      agencyArchCam.lookAt(smoothArchFX * 0.10, 0.04, -4.5);

      // Update Optional Ethereal Agency Backdrop Art — strictly confined to Agency Section 1 (Stage 0: OVERVIEW), deeply blended, zero mouse motion!
      const echoTargetVis =
        agencyEchoesEnabled && isHubView() && agencyEchoSlots.length > 0
          ? s0MetaAppear * hubStageVis[0]
          : 0.0;
      smoothAgencyEchoVis += (echoTargetVis - smoothAgencyEchoVis) * (1 - Math.exp(-dt * 4.0));
      if (smoothAgencyEchoVis > 0.004) {
        for (let i = 0; i < agencyEchoSlots.length; i++) {
          const sl = agencyEchoSlots[i];
          if (!sl.tex) {
            sl.mesh.visible = false;
            continue;
          }
          // Anchored strictly to Agency Section 1 (y = 0) so scrolling down cleanly scrolls them away off-top
          const distToCam = Math.max(2.0, uiCam.position.z - sl.worldZ);
          const halfHAtZ = Math.tan(THREE.MathUtils.degToRad(uiCam.fov * 0.5)) * distToCam;
          const halfWAtZ = halfHAtZ * uiCam.aspect;
          const anchorWorldX = sl.worldXFrac * halfWAtZ;
          const anchorWorldY = sl.worldYOff * halfHAtZ;

          // Slow calm organic breathing crossfade — zero pointer tracking or mouse tilt!
          const breathe = 0.48 + 0.52 * smoothstepJS(-0.65, 0.72, Math.sin(elapsed * sl.fadeSpeed + sl.fadePhase));
          const baseOp = sl.isFallbackArt ? 0.14 : 0.19;
          const op = smoothAgencyEchoVis * breathe * baseOp;
          sl.mesh.visible = op > 0.002;
          if (!sl.mesh.visible) continue;

          // Gently floaty weightless hover (soft multi-harmonic sway, micro-bob & subtle roll)
          const floatX = Math.sin(elapsed * 0.34 + sl.driftPhase) * 0.115 + Math.cos(elapsed * 0.19 + sl.fadePhase) * 0.045;
          const floatY = Math.cos(elapsed * 0.28 + sl.driftPhase * 1.25) * 0.135 + Math.sin(elapsed * 0.17 + sl.driftPhase) * 0.045;
          const floatZ = Math.sin(elapsed * 0.22 + sl.fadePhase) * 0.09;
          const floatRot = sl.rotBase + Math.sin(elapsed * 0.26 + sl.driftPhase) * 0.026;
          const scH = sl.baseH * (1.0 + 0.025 * Math.sin(elapsed * 0.22 + sl.fadePhase));
          const scW = scH * sl.imgAspect;

          sl.mesh.position.set(anchorWorldX + floatX, anchorWorldY + floatY, sl.worldZ + floatZ);
          sl.mesh.scale.set(scW, scH, 1);
          sl.mesh.rotation.set(0, 0, floatRot);
          sl.mat.uniforms.uTime.value = elapsed;
          sl.mat.uniforms.uOpacity.value = op;
          (sl.mat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
          (sl.mat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
        }
      } else {
        for (const sl of agencyEchoSlots) sl.mesh.visible = false;
      }
    } else {
      smoothAgencyEchoVis = 0;
      for (const sl of agencyEchoSlots) sl.mesh.visible = false;
    }

    // Update Infinite-Resolution Calligraphic Silk-Drapery Field for DUO (Desktop only)
    const duoSplineActive = activeMode === 'duo' && !isHubView();
    duoSplineMat.uniforms.uVis.value = duoSplineActive ? s0MetaAppear : 0.0;
    if (duoSplineActive) {
      smoothDuoPartnerMix += ((duoActiveIdx === 1 ? 1.0 : 0.0) - smoothDuoPartnerMix) * (1 - Math.exp(-dt * 3.2));
      duoSplineMat.uniforms.uTime.value = elapsed;
      duoSplineMat.uniforms.uAudioLevel.value = currentMouthOpen;
      duoSplineMat.uniforms.uStage.value = smoothStage;
      duoSplineMat.uniforms.uActivePartner.value = smoothDuoPartnerMix;
      (duoSplineMat.uniforms.uColA.value as THREE.Color).set(primarySlot.autoAccentA || curAccentA);
      (duoSplineMat.uniforms.uColB.value as THREE.Color).set(secondarySlot.autoAccentA || curAccentB);
    }

    pbrPointA.color.copy(curAccentA);
    pbrPointA.position.set(-1.4, camWorldY + 0.8, 1.8);
    pbrPointB.color.copy(curAccentB);
    pbrPointB.position.set(1.4, camWorldY - 0.6, 1.6);
    pbrKeyLight.position.set(2.2, camWorldY + 2.8, 3.6);

    if (isHubView()) {
      const halfHNow = Math.tan(THREE.MathUtils.degToRad(BASE_FOV * 0.5)) * uiCam.position.z;
      const hubFullHNow = Math.min(halfHNow * 1.54, (halfHNow * uiCam.aspect * 1.72) / (1680 / 1140));
      const baseTitleH = (hubFullHNow / 1140) * 620;
      const landingY = hubOverviewMesh.position.y + hubFullHNow * (0.5 - 190 / 1140);

      // 1) Intro subtitles permanently suppressed — opening belongs purely to the sculpted Agency monolith
      agencyIntroSubMesh.visible = false;

      // 2) Heavy-Gravity Monolith Drop & Steel Slam into permanent Stage 0 header seat
      const dropP = Math.max(0, Math.min(1, agencyIntroPhase / agencyDropFrac));
      const gravFall = dropP * dropP * (0.30 + 0.70 * dropP);
      const dropVel = dropP < 1 ? dropP * (0.60 + 2.10 * dropP) : 0;
      const slamRecoilY =
        agencyIntroPhase >= agencyDropFrac
          ? -Math.sin(agencyAfterSlam * Math.PI * 2.2) * Math.exp(-agencyAfterSlam * 8.5) * (baseTitleH * 0.058)
          : 0;
      const slamSquash =
        agencyIntroPhase >= agencyDropFrac
          ? Math.sin(agencyAfterSlam * Math.PI * 1.45) * Math.exp(-agencyAfterSlam * 13.5)
          : 0;

      const heroY =
        agencyIntroPhase < agencyDropFrac
          ? landingY + halfHNow * 1.48 * (1.0 - gravFall)
          : landingY + slamRecoilY;
      const heroZ = agencyIntroPhase < agencyDropFrac ? 0.30 * (1.0 - gravFall) : 0.0;
      const heroScX =
        agencyIntroPhase < agencyDropFrac
          ? baseTitleH * (1.16 - 0.16 * gravFall)
          : baseTitleH * (1.0 + 0.052 * slamSquash);
      const heroScY =
        agencyIntroPhase < agencyDropFrac
          ? baseTitleH * (1.16 - 0.16 * gravFall) * (1.0 + 0.075 * dropP * dropP)
          : baseTitleH * (1.0 - 0.062 * slamSquash);
      const heroPose = { x: 0, y: heroY, z: heroZ };

      const stage0TitleVis = Math.pow(Math.max(0, 1.0 - Math.abs(smoothStage) * 1.25), 1.15);
      const heroVis = smoothstepJS(0.01, 0.09, agencyIntroPhase) * stage0TitleVis;

      agencyHeroTitleMesh.visible = heroVis > 0.005;
      agencyHeroTitleMesh.position.set(0, heroY, heroZ);
      agencyHeroTitleMesh.rotation.set(0, 0, 0);
      agencyHeroTitleMesh.scale.set(heroScX, heroScY, 1);
      agencyHeroTitleMat.uniforms.uVis.value = heroVis;
      agencyHeroTitleMat.uniforms.uGlow.value = 0.15;
      agencyHeroTitleMat.uniforms.uImpact.value = agencyImpactHit;
      agencyHeroTitleMat.uniforms.uTime.value = elapsed;
      agencyHeroTitleMat.uniforms.uAirSpeed.value = stageVel;
      (agencyHeroTitleMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (agencyHeroTitleMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

      // Tight vertical motion-streak afterimages ONLY during the high-velocity gravity drop (vanish cleanly on slam!)
      const dropStreakVis =
        agencyIntroPhase > 0.08 && agencyIntroPhase < agencyDropFrac + 0.02
          ? smoothstepJS(0.08, 0.22, agencyIntroPhase) *
            (1.0 - smoothstepJS(agencyDropFrac - 0.02, agencyDropFrac + 0.02, agencyIntroPhase)) *
            stage0TitleVis
          : 0;
      for (const tr of agencyTitleTrails) {
        const tVis = dropStreakVis * (1.0 - tr.trailFactor * 0.72) * 0.24;
        tr.mesh.visible = tVis > 0.004;
        if (!tr.mesh.visible) continue;
        tr.mesh.position.set(0, heroY + tr.trailFactor * halfHNow * 0.16 * Math.min(1.5, dropVel), heroZ - tr.trailFactor * 0.04);
        tr.mesh.scale.set(heroScX, heroScY, 1);
        tr.mat.uniforms.uVis.value = tVis;
        tr.mat.uniforms.uImpact.value = 0;
        tr.mat.uniforms.uTime.value = elapsed;
        (tr.mat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
        (tr.mat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
      }

      const ambientAuraVis = stage0TitleVis * s0MetaAppear;
      const showAgencyFx = ambientAuraVis > 0.004 || agencyImpactHit > 0.004;
      agencyFxMesh.visible = showAgencyFx;
      if (showAgencyFx) {
        uiCam.updateMatrixWorld();
        const projTitle = new THREE.Vector3(heroPose.x, heroPose.y, heroPose.z).project(uiCam);
        const titleU = THREE.MathUtils.clamp(projTitle.x * 0.5 + 0.5, 0.15, 0.85);
        const titleV = THREE.MathUtils.clamp(projTitle.y * 0.5 + 0.5, 0.15, 0.85);
        (agencyFxMat.uniforms.uTitleUv.value as THREE.Vector2).set(titleU, titleV);
        agencyFxMat.uniforms.uTime.value = elapsed;
        agencyFxMat.uniforms.uWarp.value = ambientAuraVis;
        agencyFxMat.uniforms.uImpact.value = agencyImpactHit;
        (agencyFxMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
        (agencyFxMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
      }

      hubOverviewMesh.visible = hubStageVis[0] > 0.005;
      hubOverviewMat.uniforms.uVis.value = hubStageVis[0];
      hubOverviewMat.uniforms.uTime.value = elapsed;
      hubOverviewMat.uniforms.uAirSpeed.value = stageVel;
      hubOverviewMat.uniforms.uAirPressure.value = airPressure;
      hubOverviewMat.uniforms.uAudioLevel.value = currentMouthOpen;
      for (let i = 0; i < 4; i++) {
        (hubOverviewMat.uniforms.uFeaturedBoxes.value as THREE.Vector4[])[i].copy(hubFeaturedBoxes[i]);
      }
      (hubOverviewMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (hubOverviewMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

      hubTalentsInfoMesh.visible = hubStageVis[1] > 0.005;
      hubTalentsInfoMat.uniforms.uVis.value = hubStageVis[1];
      hubTalentsInfoMat.uniforms.uTabFade.value = agTabFade;
      hubTalentsInfoMat.uniforms.uTabShiftY.value = agTabShiftY;
      hubTalentsInfoMat.uniforms.uTime.value = elapsed;
      hubTalentsInfoMat.uniforms.uAirSpeed.value = stageVel;
      hubTalentsInfoMat.uniforms.uAirPressure.value = airPressure;
      hubTalentsInfoMat.uniforms.uAudioLevel.value = currentMouthOpen;
      for (let i = 0; i < 4; i++) {
        (hubTalentsInfoMat.uniforms.uFeaturedBoxes.value as THREE.Vector4[])[i].copy(agencyFeaturedBoxes[i]);
      }
      for (let i = 0; i < 8; i++) {
        (hubTalentsInfoMat.uniforms.uSealedBoxes.value as THREE.Vector4[])[i].copy(agencySealedBoxes[i]);
      }
      (hubTalentsInfoMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (hubTalentsInfoMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

      hubBroadcastMesh.visible = hubStageVis[2] > 0.005;
      hubBroadcastMat.uniforms.uVis.value = hubStageVis[2];
      hubBroadcastMat.uniforms.uTime.value = elapsed;
      hubBroadcastMat.uniforms.uAirSpeed.value = stageVel;
      hubBroadcastMat.uniforms.uAirPressure.value = airPressure;
      hubBroadcastMat.uniforms.uAudioLevel.value = currentMouthOpen;
      (hubBroadcastMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (hubBroadcastMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

      hubBroadcastRightMesh.visible = hubStageVis[2] > 0.005;
      hubBroadcastRightMat.uniforms.uVis.value = hubStageVis[2];
      hubBroadcastRightMat.uniforms.uTime.value = elapsed;
      hubBroadcastRightMat.uniforms.uAirSpeed.value = stageVel;
      hubBroadcastRightMat.uniforms.uAirPressure.value = airPressure;
      hubBroadcastRightMat.uniforms.uAudioLevel.value = currentMouthOpen;
      (hubBroadcastRightMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (hubBroadcastRightMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

      hubOfficialMesh.visible = hubStageVis[3] > 0.005;
      hubOfficialMat.uniforms.uVis.value = hubStageVis[3];
      hubOfficialMat.uniforms.uTime.value = elapsed;
      hubOfficialMat.uniforms.uAirSpeed.value = stageVel;
      hubOfficialMat.uniforms.uAirPressure.value = airPressure;
      hubOfficialMat.uniforms.uAudioLevel.value = currentMouthOpen;
      (hubOfficialMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (hubOfficialMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
    }

    const videoActiveWeight = isHubView()
      ? hubStageVis[2]
      : activePhase === 'predebut'
        ? Math.max(stageVis[0], stageVis[1])
        : stageVis[1];

    pbrVideoBox.visible = videoActiveWeight > 0.05;
    pbrSlabMaterial.opacity = videoActiveWeight * 0.94;
    videoShaderMat.uniforms.uOpacity.value = videoActiveWeight;
    videoShaderMat.uniforms.uTime.value = elapsed;
    videoShaderMat.uniforms.uHover.value +=
      ((videoBoxHovered ? 1 : 0) - videoShaderMat.uniforms.uHover.value) * (1 - Math.exp(-dt * 10));
    (videoShaderMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
    (videoShaderMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

    const isRightVideo = isHubView() || (activePhase === 'predebut' && smoothStage < 1.5);
    const videoBaseX = isHubView() ? hubVideoX : isRightVideo ? videoRightX : videoLeftX;
    const videoBaseY = isHubView() ? hubVideoY : isRightVideo ? videoRightY : videoLeftY;
    const videoScale = isHubView() ? 1.24 : 1.0;
    pbrVideoBox.scale.set(videoScale, videoScale, videoScale);
    pbrVideoBox.position.set(videoBaseX, videoBaseY + Math.sin(elapsed * 0.9) * 0.006, 0.10);
    pbrVideoBox.rotation.set(
      0.03 - wallPtr.y * 0.035,
      (isRightVideo ? -0.13 : 0.13) + wallPtr.x * 0.045,
      0
    );

    if (!isHubView()) {
      agencyFxMesh.visible = false;
    }
    smokeInstanced.visible = openingSmokeVeil > 0.01;
    if (smokeInstanced.visible) {
      smokeInstanced.count = 5;
      smokeMat.uniforms.uTime.value = elapsed;
      smokeMat.uniforms.uOpeningVeil.value = openingSmokeVeil;
      smokeMat.uniforms.uStage.value = smoothStage;
      smokeMat.uniforms.uAirPressure.value = activeMode === 'agency' ? 0 : airPressure;
      smokeMat.uniforms.uPortalWarp.value = agencyPortalWarp;
      smokeMat.uniforms.uIsAgency.value = activeMode === 'agency' ? 1.0 : 0.0;
      (smokeMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (smokeMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
    }

    // Skip extra full-screen FBM smoke quads in Agency & Duo (which already have bespoke 3D silk/drapery shaders!)
    const bgSmokeVis = activeMode === 'solo' ? smoothstepJS(0.15, 0.90, 1.0 - openingSmokeVeil) : 0.0;
    bgSmokeMat.uniforms.uVis.value = bgSmokeVis;
    if (bgSmokeVis > 0.004) {
      bgSmokeMat.uniforms.uTime.value = elapsed;
      bgSmokeMat.uniforms.uStage.value = smoothStage;
      bgSmokeMat.uniforms.uIsAgency.value = activeMode === 'agency' ? 1.0 : 0.0;
      (bgSmokeMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (bgSmokeMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
    }

    const s0ExitMask = Math.pow(Math.max(0, 1.0 - smoothStage * 1.35), 1.2);

    if (showAgBar) {
      uiCam.updateMatrixWorld();
      const agInfoH = hubTalentsInfoMesh.scale.y;
      const agInfoW = agInfoH * (1280 / 1180);
      const anchorWorldX = hubTalentsInfoMesh.position.x - agInfoW * 0.5 + (40 / 1280) * agInfoW;
      const anchorWorldY = hubTalentsInfoMesh.position.y + agInfoH * 0.5;
      const proj = new THREE.Vector3(anchorWorldX, anchorWorldY, 0).project(uiCam);
      const screenX = (proj.x * 0.5 + 0.5) * window.innerWidth;
      const screenY = (0.5 - proj.y * 0.5) * window.innerHeight;
      const gapPx = Math.max(18, Math.round(window.innerHeight * 0.028));
      agencyRosterBar.style.transform = `translate3d(${Math.round(screenX)}px, ${Math.round(screenY - cachedAgBarH - gapPx)}px, 0)`;
      agencyRosterBar.style.opacity = agBarOpacity.toFixed(3);
      agencyRosterBar.style.pointerEvents = agBarOpacity > 0.5 ? 'auto' : 'none';
    } else {
      agencyRosterBar.style.opacity = '0';
      agencyRosterBar.style.pointerEvents = 'none';
    }
    hubUiGroup.visible = isHubView();
    talentUiGroup.visible = !isHubView();

    introLabelMesh.visible = introLabelVis > 0.005;
    introLabelMat.uniforms.uTime.value = elapsed;
    introLabelMat.uniforms.uVis.value = introLabelVis;
    introLabelMat.uniforms.uAirSpeed.value = stageVel;
    introLabelMat.uniforms.uAudioLevel.value = currentMouthOpen;
    (introLabelMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
    (introLabelMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

    let enReveal = 0.0;
    let memberEnReveal = 0.0;
    let jpReveal = 0.0;

    if (introClock <= 4.2 || s0ExitMask <= 0.12) {
      enReveal = 1.0;
    } else if (activeMode === 'duo' && duoMemberGlyphs.length > 0) {
      const seg = 7.75;
      const cycle = heroCycleClock % (seg * 3);
      if (cycle < 5.5) {
        enReveal = 1.0;
      } else if (cycle < seg) {
        const t = (cycle - 5.5) / 2.25;
        enReveal = 1.0 - smoothstepJS(0.0, 0.42, t);
        memberEnReveal = smoothstepJS(0.56, 1.0, t);
      } else if (cycle < seg + 5.5) {
        memberEnReveal = 1.0;
      } else if (cycle < seg * 2) {
        const t = (cycle - (seg + 5.5)) / 2.25;
        memberEnReveal = 1.0 - smoothstepJS(0.0, 0.42, t);
        jpReveal = smoothstepJS(0.56, 1.0, t);
      } else if (cycle < seg * 2 + 5.5) {
        jpReveal = 1.0;
      } else {
        const t = (cycle - (seg * 2 + 5.5)) / 2.25;
        jpReveal = 1.0 - smoothstepJS(0.0, 0.42, t);
        enReveal = smoothstepJS(0.56, 1.0, t);
      }
    } else {
      const seg = 7.75;
      const cycle = heroCycleClock % (seg * 2);
      if (cycle < 5.5) {
        enReveal = 1.0;
      } else if (cycle < seg) {
        const t = (cycle - 5.5) / 2.25;
        enReveal = 1.0 - smoothstepJS(0.0, 0.42, t);
        jpReveal = smoothstepJS(0.56, 1.0, t);
      } else if (cycle < seg + 5.5) {
        jpReveal = 1.0;
      } else {
        const t = (cycle - (seg + 5.5)) / 2.25;
        jpReveal = 1.0 - smoothstepJS(0.0, 0.42, t);
        enReveal = smoothstepJS(0.56, 1.0, t);
      }
    }

    const activeSlotRef =
      activeMode === 'duo' && duoActiveIdx === 1 && secondarySlot.model ? secondarySlot : primarySlot;
    const unitLeadA = activeMode === 'duo' ? primarySlot.autoAccentA : activeSlotRef.autoAccentA;
    const unitLeadB = activeMode === 'duo' ? secondarySlot.autoAccentA : activeSlotRef.autoAccentB;
    const memberLeadA = activeSlotRef.autoAccentA;
    const memberLeadB = activeSlotRef.autoAccentB;

    morphGlyphs.forEach((mg, idx) => {
      const stagger = idx * 0.055;
      const localM = easeInOutQuart((morphRaw - stagger) / 0.72);
      const mPeak = Math.sin(localM * Math.PI);

      const basePx = lerp(mg.introPos.x, mg.s0Pos.x, localM);
      const basePy = lerp(mg.introPos.y, mg.s0Pos.y, localM);
      const arcZ = mPeak * 0.42;
      const sc = lerp(mg.introScale, mg.s0Scale, localM);

      const mgVis = glyphAppear * s0ExitMask;
      mg.mesh.visible = mgVis > 0.005 && enReveal > 0.005;
      mg.mesh.position.set(basePx, basePy, arcZ);
      mg.mesh.rotation.y = mPeak * 1.15;
      mg.mesh.scale.set(sc * (1.0 - mPeak * 0.35), sc * (1.0 + mPeak * 0.25), 1);

      const u = mg.mat.uniforms;
      u.uTime.value = elapsed;
      u.uVis.value = mgVis;
      u.uReveal.value = enReveal;
      u.uMorphPeak.value = mPeak;
      u.uAirSpeed.value = stageVel;
      u.uAirPressure.value = airPressure;
      u.uAudioLevel.value = currentMouthOpen;
      (u.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
      (u.uAccentA.value as THREE.Color).copy(curAccentA);
      (u.uAccentB.value as THREE.Color).copy(curAccentB);
      (u.uLeadColA.value as THREE.Color).set(unitLeadA);
      (u.uLeadColB.value as THREE.Color).set(unitLeadB);
    });

    duoMemberGlyphs.forEach((mg) => {
      mg.mesh.visible = s0ExitMask > 0.005 && memberEnReveal > 0.005;
      const u = mg.mat.uniforms;
      u.uTime.value = elapsed;
      u.uVis.value = s0ExitMask;
      u.uReveal.value = memberEnReveal;
      u.uMorphPeak.value = 0;
      u.uAirSpeed.value = stageVel;
      u.uAirPressure.value = airPressure;
      u.uAudioLevel.value = currentMouthOpen;
      (u.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
      (u.uAccentA.value as THREE.Color).copy(curAccentA);
      (u.uAccentB.value as THREE.Color).copy(curAccentB);
      (u.uLeadColA.value as THREE.Color).set(memberLeadA);
      (u.uLeadColB.value as THREE.Color).set(memberLeadB);
    });

    jpGlyphs.forEach((jg) => {
      jg.mesh.visible = s0ExitMask > 0.005 && jpReveal > 0.005;
      const jMat = jg.mat;
      jMat.uniforms.uTime.value = elapsed;
      jMat.uniforms.uVis.value = s0ExitMask;
      jMat.uniforms.uReveal.value = jpReveal;
      jMat.uniforms.uAirSpeed.value = stageVel;
      jMat.uniforms.uAirPressure.value = airPressure;
      jMat.uniforms.uAudioLevel.value = currentMouthOpen;
      (jMat.uniforms.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
      (jMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
      (jMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);
      (jMat.uniforms.uLeadColA.value as THREE.Color).set(memberLeadA);
      (jMat.uniforms.uLeadColB.value as THREE.Color).set(memberLeadB);
    });

    affilMesh.visible = s0MetaAppear * s0ExitMask > 0.005;
    affilMat.uniforms.uTime.value = elapsed;
    affilMat.uniforms.uVis.value = s0MetaAppear * s0ExitMask;
    affilMat.uniforms.uAirSpeed.value = stageVel;
    affilMat.uniforms.uAudioLevel.value = currentMouthOpen;
    (affilMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
    (affilMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

    s0MetaMesh.visible = s0MetaAppear * s0ExitMask > 0.005;
    s0MetaMat.uniforms.uTime.value = elapsed;
    s0MetaMat.uniforms.uVis.value = s0MetaAppear * s0ExitMask;
    s0MetaMat.uniforms.uTabFade.value = tabFade;
    s0MetaMat.uniforms.uTabShiftY.value = tabShiftY;
    s0MetaMat.uniforms.uAirSpeed.value = stageVel;
    s0MetaMat.uniforms.uAirPressure.value = airPressure;
    s0MetaMat.uniforms.uAudioLevel.value = currentMouthOpen;
    for (let i = 0; i < 4; i++) {
      (s0MetaMat.uniforms.uFeaturedBoxes.value as THREE.Vector4[])[i].copy(profileFeaturedBoxes[i]);
    }
    for (let i = 0; i < 8; i++) {
      (s0MetaMat.uniforms.uSealedBoxes.value as THREE.Vector4[])[i].copy(profileSealedBoxes[i]);
    }
    (s0MetaMat.uniforms.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
    (s0MetaMat.uniforms.uAccentA.value as THREE.Color).copy(curAccentA);
    (s0MetaMat.uniforms.uAccentB.value as THREE.Color).copy(curAccentB);

    for (let idx = 0; idx < laterStagePanels.length; idx++) {
      const stageNum = idx + 1;
      const dist = Math.abs(smoothStage - stageNum);
      const vis = s0MetaAppear * Math.pow(Math.max(0, 1.0 - dist * 1.25), 1.15);
      stageVis[idx] = vis;
      laterStagePanels[idx].mesh.visible = vis > 0.005;

      const m = laterStagePanels[idx].mat.uniforms;
      m.uVis.value = vis;
      m.uTime.value = elapsed;
      m.uAirSpeed.value = stageVel;
      m.uAirPressure.value = airPressure;
      m.uAudioLevel.value = currentMouthOpen;
      if (idx === 0) {
        for (let i = 0; i < 12; i++) {
          (m.uActiveBoxes.value as THREE.Vector4[])[i].copy(formActiveBoxes[i]);
        }
      } else if (idx === 1) {
        for (let i = 0; i < 12; i++) {
          (m.uActiveBoxes.value as THREE.Vector4[])[i].copy(mediaActiveBoxes[i]);
        }
      }
      (m.uCharCenter.value as THREE.Vector2).set(curX, 1.0 - curY);
      (m.uAccentA.value as THREE.Color).copy(curAccentA);
      (m.uAccentB.value as THREE.Color).copy(curAccentB);
    }
  }

  // Smart backdrop cadence: keep foreground Live2D + UI locked at full native 60-165Hz,
  // while alternating the ultra-slow ambient silk backdrop (#webgl-canvas) at half-rate (50-72Hz) ONLY when settled on >75Hz monitors!
  const isHighRefreshDesktop = !isPortrait && smoothDesktopDt < 0.0132;
  const desktopBgSettled =
    isHighRefreshDesktop &&
    modelReady &&
    introClock > 4.2 &&
    Math.abs(stageVel) < 0.015 &&
    Math.abs(smoothStage - targetStage) < 0.008 &&
    transPulse >= 0.99 &&
    agencyImpactHit <= 0.004;
  const skipBgThisFrame =
    (isPortrait &&
      modelReady &&
      (mobilePerfTier >= 1 || (!isHubView() && targetStage === 1)) &&
      (mobileFrameIdx & 1) === 1) ||
    (desktopBgSettled && (desktopFrameIdx & 1) === 1);

  if (!skipBgThisFrame) {
    renderer.clear();
    renderer.render(wallScene, orthoCam);
  }
  // Never draw mode-specific UI, smoke, or overlays before /site-data.json resolves (eliminates Solo ghosting on Duo/Agency boot!)
  if (!bootConfigReady) {
    if (isPortrait && fxCanvas.style.display !== 'none') fxCanvas.style.display = 'none';
    return;
  }
  if (!skipBgThisFrame) {
    if (!isPortrait && bgSmokeMat.uniforms.uVis.value > 0.004) {
      renderer.clearDepth();
      renderer.render(bgSmokeScene, bgSmokeCam);
    }
    if (!isPortrait && duoSplineMat.uniforms.uVis.value > 0.005) {
      renderer.clearDepth();
      renderer.render(duoSplineScene, orthoCam);
    }
    if (!isPortrait && agencyArchMat.uniforms.uVis.value > 0.005) {
      renderer.clearDepth();
      renderer.render(agencyArchScene, agencyArchCam);
    }
    if (!isPortrait && smoothAgencyEchoVis > 0.004) {
      renderer.clearDepth();
      renderer.render(agencyEchoScene, uiCam);
    }
  }

  if (pixiApp && modelReady && (!isHubView() || showAgencyLiveModel)) {
    // Lock-step Cubism physics & expressions synchronously at full VSync framerate;
    // on ultra-heavy rigs on 120Hz phones, cap Cubism WASM deformation at 60Hz (every ~15ms) while
    // pixiApp.render() + batched WebGL renderer still glides camera zooms at native 60-120Hz!
    const dtMs = dt * 1000;
    const mobileHeavyActive = isActiveMobileHeavyRig();
    mobileCubismDtAccumMs += dtMs;
    const minCubismIntervalMs = isPortrait
      ? mobilePerfTier >= 2
        ? 31.0
        : mobileHeavyActive
        ? 15.5
        : 0
      : 0;
    const runCubismUpdateNow = minCubismIntervalMs <= 0 || mobileCubismDtAccumMs >= minCubismIntervalMs;
    if (runCubismUpdateNow) {
      const stepMs = Math.min(80, mobileCubismDtAccumMs);
      mobileCubismDtAccumMs = 0;
      if (primarySlot.model?.visible) {
        if (primarySlot.model.automator?.autoUpdate) primarySlot.model.automator.autoUpdate = false;
        primarySlot.model.update(stepMs);
      }
      if (secondarySlot.model?.visible) {
        if (secondarySlot.model.automator?.autoUpdate) secondarySlot.model.automator.autoUpdate = false;
        secondarySlot.model.update(stepMs);
      }
    }
    if (mainLayer) {
      // Keep Live2D offscreen filter disabled on live phones (eliminates Adreno MSAA lag & white dotty edge seams!)
      const needShowcaseFilter = !isPortrait || activePhase === 'predebut';
      const hasFilter = Boolean(mainLayer.filters && mainLayer.filters.length > 0);
      if (needShowcaseFilter && !hasFilter) {
        mainLayer.filters = [showcaseFilter];
      } else if (!needShowcaseFilter && hasFilter) {
        mainLayer.filters = [];
      }
      if (needShowcaseFilter) {
        // Always span the full viewport so wide wings, capes, and halos are NEVER clipped!
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        if (
          mainLayer.filterArea.x !== 0 ||
          mainLayer.filterArea.y !== 0 ||
          mainLayer.filterArea.width !== vw ||
          mainLayer.filterArea.height !== vh
        ) {
          mainLayer.filterArea.x = 0;
          mainLayer.filterArea.y = 0;
          mainLayer.filterArea.width = vw;
          mainLayer.filterArea.height = vh;
        }
      }
    }
    pixiApp.render();
  }

  if (isPortrait) {
    if (fxCanvas.style.display !== 'none') fxCanvas.style.display = 'none';
  } else {
    if (fxCanvas.style.display === 'none') fxCanvas.style.display = 'block';
    const fx = ensureFxRenderer();
    fx.clear();
    if (pbrVideoBox.visible) {
      fx.render(pbrScene, uiCam);
      fx.clearDepth();
    }
    fx.render(uiScene, uiCam);
    if (smokeInstanced.visible || agencyFxMesh.visible || fxScene.children.length > 2) {
      fx.clearDepth();
      fx.render(fxScene, fxCam);
    }
  }
}

requestAnimationFrame(tick);
