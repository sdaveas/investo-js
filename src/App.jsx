import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend, ReferenceDot,
  PieChart, Pie, Cell,
  AreaChart, Area,
  BarChart as RBarChart, Bar, ReferenceLine,
} from 'recharts';
import {
  BarChart3, ArrowUpRight, ArrowDownRight,
  DollarSign, AlertCircle, Search, Loader2,
  History, Zap, CheckCircle2, X,
  PanelLeftClose, PanelLeftOpen,
  ShoppingCart, HandCoins, Trash2, Pencil, Plus, Minus, Upload, Download, Sparkles, ShieldCheck,
  LogIn, LogOut, Cloud, Github, Heart, Moon, Sun, FileText, Menu, Coffee, RefreshCw,
  ChevronLeft, ChevronRight, Share2, Camera, Check, Link, ExternalLink, Maximize2, Minimize2,
  Landmark, Eye, EyeOff, FolderOpen, ChevronDown,
  Copy, Clock,
} from 'lucide-react';
import { toPng } from 'html-to-image';
import { searchTickers, fetchPrices, fetchQuote, fetchIntradayPrices, fetchExchangeRates } from './api';
import { simulate, computeStats } from './simulation';
import { supabase } from './supabase';
import {
  PBKDF2_ITERATIONS, MAX_PLAINTEXT_BYTES, MAX_CIPHERTEXT_CHARS, MAX_CACHE_CIPHERTEXT_CHARS,
  deriveKek, dekAad, recoveryAad, vaultAad, wrapDek, unwrapDek, generateDek, generateRecoveryCode,
  normalizeRecoveryCode, encryptVault, decryptVault, sanitizeTx, validateVault, validateVaultKeysRow,
  coerceLegacyDate, b64encode, exportDekBytes, importDekKey, bytesEqual,
} from './crypto';
import {
  getGuestLocalPortfolio, readVaultCache, writeVaultCache, clearVaultCache, clearCurrentUserLocalKeys,
  sha256Hex, readUiPrefs, writeUiPrefs, exportVaultBackup, ensureProfileRow, checkBootState,
  countLegacyRows, fetchLegacyIdentity, loadLegacyVault, fetchVaultKeys, fetchVault, createVaultRpc,
  updateVaultKeys, updateProfile as updateProfileDb, deleteOwnVaultRows, cleanupAfterMigration,
  cleanupStaleProfile, saveVault, insertVaultSnapshot, normalizeProfilePrefs, mapLegacyToVault,
  guestLocalToVaultPortfolio, dedupePortfolioNames, normalizeImportedAsset, readLegacyMirrors,
  diffMirrorAgainstLegacy, hasStoredUiPrefs,
} from './vaultDb';
import {
  ensureDefaultRegularPortfolio, setRegularModeMarker, syncRegularVault,
  deleteVaultKeysRow, deleteVaultRow, restoreVaultKeysRow,
  createApiKey, listApiKeys, deleteApiKey,
} from './plainDb';
import { Analytics } from '@vercel/analytics/react';

// AI edge functions are called through our own /api/ai proxy (works for guests too)
async function invokeAi(fn, body) {
  const res = await fetch(`/api/ai/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `AI request failed (${res.status})`);
  return data;
}

const COLORS = [
  '#3b82f6', '#8b5cf6', '#10b981', '#f59e0b',
  '#ef4444', '#06b6d4', '#ec4899', '#84cc16',
];

const currencyFormatters = {
  USD: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }),
  EUR: new Intl.NumberFormat('en-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }),
};
const getCurrencySymbol = (c) => c === 'EUR' ? '€' : '$';
let _displayCurrency = 'EUR';
const formatCurrency = (val) => (currencyFormatters[_displayCurrency] || currencyFormatters.USD).format(val);

const formatPercent = (val) => `${(val * 100).toFixed(1)}%`;

const formatShort = (val) => {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  const sym = getCurrencySymbol(_displayCurrency);
  if (abs >= 1_000_000) return `${sign}${sym}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${sym}${(abs / 1_000).toFixed(0)}k`;
  return `${sign}${sym}${abs.toFixed(0)}`;
};

const formatShortDate = (d) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const fiveYearsAgo = new Date();
fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5);
const DEFAULT_AMOUNT = 1000;
const TODAY = new Date().toISOString().split('T')[0];

const CASH_TICKER = '_CASH';
const isCashTx = (tx) => tx.ticker === CASH_TICKER;
const displayTicker = (t) => t === CASH_TICKER ? 'CASH' : t;

const MONTHS_MAP = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

const parseNaturalTx = (text) => {
  const lower = text.toLowerCase().trim();
  if (!lower) return null;

  // Action — check for bank keywords first
  const isDeposit = /\b(deposit(ed)?|bank\s*deposit)\b/.test(lower);
  const isWithdraw = /\b(withdraw(n|al)?|bank\s*withdraw(al)?)\b/.test(lower);
  if (isDeposit || isWithdraw) {
    // Bank transaction — only need amount and date
    let date = null;
    let cleaned = lower;
    let m = cleaned.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) { date = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); }
    if (!date) { m = cleaned.match(/(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) { date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); } }
    if (!date) { m = cleaned.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+(\d{1,2}),?\s*(\d{4})/); if (m) { date = `${m[3]}-${MONTHS_MAP[m[1].slice(0, 3)]}-${m[2].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); } }
    if (!date) { m = cleaned.match(/(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*,?\s*(\d{4})/); if (m) { date = `${m[3]}-${MONTHS_MAP[m[2].slice(0, 3)]}-${m[1].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); } }
    let amount = null;
    m = cleaned.match(/\$\s?([\d,]+(?:\.\d+)?)\s*([km])?/i);
    if (m) { amount = parseFloat(m[1].replace(/,/g, '')); if (m[2]?.toLowerCase() === 'k') amount *= 1000; if (m[2]?.toLowerCase() === 'm') amount *= 1000000; }
    if (!amount) { m = cleaned.match(/\b(\d[\d,]*(?:\.\d+)?)\s*([km])\b/i); if (m) { amount = parseFloat(m[1].replace(/,/g, '')); if (m[2].toLowerCase() === 'k') amount *= 1000; if (m[2].toLowerCase() === 'm') amount *= 1000000; } }
    if (!amount) { m = cleaned.match(/\b(\d[\d,]*(?:\.\d+)?)\b/); if (m && parseFloat(m[1].replace(/,/g, '')) >= 1) amount = parseFloat(m[1].replace(/,/g, '')); }
    return { type: isDeposit ? 'deposit' : 'withdraw', amount, date, asset: '_BANK', sellAll: false, sellFraction: null };
  }
  const type = /\b(sell|sold)\b/.test(lower) ? 'sell' : 'buy';

  // Date — extract and remove from text
  let date = null;
  let cleaned = lower;
  // MM/DD/YYYY
  let m = cleaned.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) {
    date = `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    cleaned = cleaned.replace(m[0], ' ');
  }
  // YYYY-MM-DD
  if (!date) {
    m = cleaned.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) { date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); }
  }
  // Month DD, YYYY
  if (!date) {
    m = cleaned.match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+(\d{1,2}),?\s*(\d{4})/);
    if (m) { date = `${m[3]}-${MONTHS_MAP[m[1].slice(0, 3)]}-${m[2].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); }
  }
  // DD Month YYYY
  if (!date) {
    m = cleaned.match(/(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*,?\s*(\d{4})/);
    if (m) { date = `${m[3]}-${MONTHS_MAP[m[2].slice(0, 3)]}-${m[1].padStart(2, '0')}`; cleaned = cleaned.replace(m[0], ' '); }
  }

  // Amount — prefer $X,XXX then number+K/M then standalone large number
  let amount = null;
  m = cleaned.match(/\$\s?([\d,]+(?:\.\d+)?)\s*([km])?/i);
  if (m) {
    amount = parseFloat(m[1].replace(/,/g, ''));
    if (m[2]?.toLowerCase() === 'k') amount *= 1000;
    if (m[2]?.toLowerCase() === 'm') amount *= 1000000;
    cleaned = cleaned.replace(m[0], ' ');
  }
  if (!amount) {
    m = cleaned.match(/\b(\d[\d,]*(?:\.\d+)?)\s*([km])\b/i);
    if (m) {
      amount = parseFloat(m[1].replace(/,/g, ''));
      if (m[2].toLowerCase() === 'k') amount *= 1000;
      if (m[2].toLowerCase() === 'm') amount *= 1000000;
      cleaned = cleaned.replace(m[0], ' ');
    }
  }
  if (!amount) {
    m = cleaned.match(/\b(\d[\d,]*(?:\.\d+)?)\b/);
    if (m && parseFloat(m[1].replace(/,/g, '')) >= 100) {
      amount = parseFloat(m[1].replace(/,/g, ''));
      cleaned = cleaned.replace(m[0], ' ');
    }
  }

  // Detect quantity keywords
  const sellAll = /\ball\b/.test(cleaned);
  const sellFraction = /\bhalf\b/.test(cleaned) ? 0.5 : /\bquarter\b/.test(cleaned) ? 0.25 : /\bthird\b/.test(cleaned) ? (1 / 3) : null;

  // Asset — strip action words and prepositions
  const asset = cleaned
    .replace(/\b(buy|bought|sell|sold|purchase[d]?)\b/g, '')
    .replace(/\b(at|on|for|of|in|the|worth|dollars?|usd|with|some|shares?|all|my|their|its|every|entire|total|position|everything|portfolio|half|quarter|third)\b/g, '')
    .replace(/[,$]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!asset) return null;
  return { type, amount, date, asset, sellAll, sellFraction };
};

// Compose a polished share image with premium styling
const composeShareImage = (rawBlob, isDark) =>
  new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const pad = 80;
      const radius = 32;
      const brandH = 56;
      const w = img.width + pad * 2;
      const h = img.height + pad * 2 + brandH;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');

      // Rich gradient background
      const bgGrad = ctx.createLinearGradient(0, 0, w, h);
      if (isDark) {
        bgGrad.addColorStop(0, '#0c1222');
        bgGrad.addColorStop(0.3, '#141e33');
        bgGrad.addColorStop(0.7, '#111827');
        bgGrad.addColorStop(1, '#0c1222');
      } else {
        bgGrad.addColorStop(0, '#c7d2fe');
        bgGrad.addColorStop(0.3, '#e0e7ff');
        bgGrad.addColorStop(0.7, '#ddd6fe');
        bgGrad.addColorStop(1, '#c7d2fe');
      }
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle radial glow behind the card
      const glow = ctx.createRadialGradient(w / 2, h * 0.4, 0, w / 2, h * 0.4, w * 0.6);
      if (isDark) {
        glow.addColorStop(0, 'rgba(59,130,246,0.08)');
        glow.addColorStop(0.5, 'rgba(139,92,246,0.04)');
        glow.addColorStop(1, 'transparent');
      } else {
        glow.addColorStop(0, 'rgba(99,102,241,0.12)');
        glow.addColorStop(0.5, 'rgba(139,92,246,0.06)');
        glow.addColorStop(1, 'transparent');
      }
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Card shadow (double layer for depth)
      ctx.save();
      ctx.shadowColor = isDark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.15)';
      ctx.shadowBlur = 60;
      ctx.shadowOffsetY = 20;
      ctx.beginPath();
      ctx.roundRect(pad, pad, img.width, img.height, radius);
      ctx.fillStyle = isDark ? '#1e293b' : '#ffffff';
      ctx.fill();
      ctx.restore();

      // Draw screenshot with rounded clip
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(pad, pad, img.width, img.height, radius);
      ctx.clip();
      ctx.drawImage(img, pad, pad);
      ctx.restore();

      // Subtle border on card
      ctx.beginPath();
      ctx.roundRect(pad, pad, img.width, img.height, radius);
      ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.1)' : 'rgba(99,102,241,0.15)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Branding bar
      const brandY = h - brandH + 8;
      ctx.textAlign = 'center';
      // App name
      const fontSize = Math.round(w * 0.022);
      ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillStyle = isDark ? 'rgba(148,163,184,0.35)' : 'rgba(100,116,139,0.3)';
      ctx.fillText('WHAT I HAVE', w / 2, brandY + fontSize * 0.4);
      // Accent dot
      ctx.beginPath();
      ctx.arc(w / 2 - fontSize * 2.8, brandY + fontSize * 0.12, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#3b82f6';
      ctx.fill();

      c.toBlob((blob) => resolve(blob), 'image/png');
    };
    img.src = URL.createObjectURL(rawBlob);
  });

// ─── Intraday Price Picker ──────────────────────────────────────────────────

const IntradayPricePicker = ({ ticker, date, price, onPriceChange, accentColor = 'emerald' }) => {
  const [expanded, setExpanded] = useState(false);
  const [intradayData, setIntradayData] = useState(null); // null = not fetched, [] = no data
  const [loading, setLoading] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState(null);
  const [priceCurrency, setPriceCurrency] = useState(null); // native currency of the asset's price
  const chartRef = useRef(null);

  const ringClass = `focus:ring-${accentColor}-500`;
  const priceSymbol = getCurrencySymbol(priceCurrency || _displayCurrency);

  // Fetch intraday data when expanded and ticker+date are available
  useEffect(() => {
    if (!expanded || !ticker || !date) return;
    let cancelled = false;
    setLoading(true);
    fetchIntradayPrices(ticker, date).then((result) => {
      if (cancelled) return;
      if (result) {
        setIntradayData(result.prices || []);
        if (result.currency) setPriceCurrency(result.currency);
      } else {
        setIntradayData([]);
      }
      setLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setIntradayData([]);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [expanded, ticker, date]);

  if (price == null && !expanded) {
    return (
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Price per Unit</label>
        <button onClick={() => { setExpanded(true); setIntradayData(null); }} className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl py-2.5 px-3 text-xs font-bold text-slate-400 text-left hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
          Closing Price (default) — tap to override
        </button>
      </div>
    );
  }

  if (price != null && !expanded) {
    return (
      <div>
        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Price per Unit</label>
        <div className="flex items-center gap-2">
          <button onClick={() => { setExpanded(true); setIntradayData(null); }} className="flex-1 bg-slate-100 dark:bg-slate-700 rounded-xl py-2.5 px-3 text-xs font-bold text-slate-600 dark:text-slate-300 text-left hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors">
            <span className="text-slate-400">{priceSymbol}</span>{Number(price).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </button>
          <button onClick={() => { onPriceChange(null); setExpanded(false); }} className="p-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-400 hover:text-slate-600 hover:bg-slate-200 dark:hover:bg-slate-600 transition-colors" title="Use closing price">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  // Expanded state — show chart or input
  const hasData = intradayData && intradayData.length > 0;
  const minPrice = hasData ? Math.min(...intradayData.map((d) => d.price)) : 0;
  const maxPrice = hasData ? Math.max(...intradayData.map((d) => d.price)) : 0;
  const priceRange = maxPrice - minPrice || 1;

  const handleChartClick = (e) => {
    if (!hasData || !chartRef.current) return;
    const rect = chartRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const idx = Math.min(intradayData.length - 1, Math.max(0, Math.round((x / rect.width) * (intradayData.length - 1))));
    onPriceChange(Math.round(intradayData[idx].price * 100) / 100);
    setExpanded(false);
  };

  const handleChartHover = (e) => {
    if (!hasData || !chartRef.current) return;
    const rect = chartRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const idx = Math.min(intradayData.length - 1, Math.max(0, Math.round((x / rect.width) * (intradayData.length - 1))));
    setHoveredIdx(idx);
  };

  return (
    <div>
      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Price per Unit</label>
      <div className="bg-slate-100 dark:bg-slate-700 rounded-xl p-3 space-y-2">
        {loading ? (
          <div className="flex items-center justify-center py-4 gap-2 text-slate-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-xs font-bold">Loading intraday prices…</span>
          </div>
        ) : hasData ? (
          <>
            <div className="flex items-center justify-between text-[10px] font-bold text-slate-400">
              <span>{intradayData[0].hour}</span>
              {hoveredIdx != null && (
                <span className="text-slate-600 dark:text-slate-200 font-black">
                  {intradayData[hoveredIdx].hour} — {priceSymbol}{intradayData[hoveredIdx].price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              )}
              <span>{intradayData[intradayData.length - 1].hour}</span>
            </div>
            <div
              ref={chartRef}
              className="relative h-16 cursor-crosshair"
              onClick={handleChartClick}
              onMouseMove={handleChartHover}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <svg viewBox={`0 0 ${intradayData.length - 1} 100`} className="w-full h-full" preserveAspectRatio="none">
                <polyline
                  fill="none"
                  stroke="#3b82f6"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                  points={intradayData.map((d, i) => `${i},${100 - ((d.price - minPrice) / priceRange) * 90 - 5}`).join(' ')}
                />
              </svg>
              {hoveredIdx != null && (
                <div
                  className="absolute top-0 bottom-0 w-px bg-blue-400 pointer-events-none"
                  style={{ left: `${(hoveredIdx / (intradayData.length - 1)) * 100}%` }}
                />
              )}
            </div>
            <p className="text-[10px] font-bold text-slate-400 text-center">Click on the chart to pick a price</p>
          </>
        ) : (
          <>
            <p className="text-[10px] font-bold text-slate-400 text-center py-1">No intraday data available for this date</p>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-bold">{priceSymbol}</span>
              <input type="number" value={price ?? ''} onChange={(e) => onPriceChange(e.target.value === '' ? null : Math.max(0, Number(e.target.value)))}
                placeholder="Enter price manually" autoFocus
                className={`w-full bg-white dark:bg-slate-800 border-none rounded-xl py-2.5 pl-8 pr-3 text-xs font-bold text-slate-600 dark:text-slate-300 focus:ring-2 ${ringClass} outline-none`} />
            </div>
          </>
        )}
        <div className="flex gap-2">
          <button onClick={() => { onPriceChange(null); setExpanded(false); }} className="flex-1 py-1.5 rounded-lg text-[10px] font-bold text-slate-400 bg-slate-200 dark:bg-slate-600 hover:bg-slate-300 dark:hover:bg-slate-500 transition-colors">
            Use Closing Price
          </button>
        </div>
      </div>
    </div>
  );
};

const LS_KEY = 'investo-portfolio';
const lsKeyFor = (pid) => pid ? `investo-portfolio-${pid}` : LS_KEY;
const GUEST_RAW_FILENAME = 'investo-guest-raw.txt';
const UNDO_DELAY_MS = 5000;
const SAVE_DEBOUNCE_MS = 400;
const sharesModeInputValid = (shares, price) => {
  const s = Number(shares);
  const p = Number(price);
  return shares != null && shares !== '' && Number.isFinite(s) && s > 0
    && price != null && price !== '' && Number.isFinite(p) && p >= 0;
};
const hasCryptoSupport = () =>
  typeof globalThis.crypto !== 'undefined' &&
  !!globalThis.crypto.subtle &&
  typeof globalThis.CompressionStream === 'function' &&
  typeof globalThis.DecompressionStream === 'function';
const genId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // ponytail: non-crypto guest fallback for v4-shaped canonical UUIDs when randomUUID is absent
  const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  const variant = (8 + Math.floor(Math.random() * 4)).toString(16);
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
};
const UUID_SHAPE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const guestCanonicalTxId = (id, otherTxs = []) => {
  let cand = typeof id === 'string' ? id.toLowerCase() : null;
  if (!cand || !UUID_SHAPE_RE.test(cand)) cand = genId();
  const used = new Set(otherTxs.map((t) => t && t.id).filter((v) => typeof v === 'string'));
  while (used.has(cand)) cand = genId();
  return cand;
};
const isPlainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const projectRefFromUrl = () => {
  try { return new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0]; } catch { return null; }
};
const authTokenKey = () => {
  const ref = projectRefFromUrl();
  return ref ? `sb-${ref}-auth-token` : null;
};
const isRetryableAuthError = (e) => {
  if (!e) return false;
  const name = e.name || '';
  const status = typeof e.status === 'number' ? e.status : null;
  if (name === 'AuthRetryableFetchError' || name === 'AbortError' || name === 'TypeError' || name === 'TimeoutError') return true;
  if (name === 'AuthApiError') return status === 408 || status === 429 || (status != null && status >= 500);
  if (String(name).startsWith('Auth')) return false;
  return true;
};
const authStorageKeys = () => {
  const ref = projectRefFromUrl();
  if (!ref) return [];
  return [`sb-${ref}-auth-token`, `sb-${ref}-auth-token-code-verifier`, `sb-${ref}-auth-token-user`];
};
const downloadTextFile = (filename, text, mime = 'text/plain') => {
  try {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch { /* ignore */ }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sameLegacyIdentity = (a, b) => {
  if (!a || !b) return false;
  if (a.digest !== b.digest) return false;
  const arrEq = (x, y) => Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]);
  if (!arrEq(a.portfolioIds || [], b.portfolioIds || [])) return false;
  if (!arrEq(a.assetIds || [], b.assetIds || [])) return false;
  if (!arrEq(a.transactionIds || [], b.transactionIds || [])) return false;
  const ca = a.counts || {}; const cb = b.counts || {};
  return ca.portfolios === cb.portfolios && ca.assets === cb.assets && ca.transactions === cb.transactions;
};
const stableStringify = (value) => {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
};
const canonicalVaultForCompare = (v) => ({
  schema: v?.schema,
  portfolios: [...(v?.portfolios || [])].sort((a, b) => String(a.id).localeCompare(String(b.id))).map((p) => ({
    id: p.id, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt,
    assets: [...(p.assets || [])].sort((a, b) => String(a.ticker).localeCompare(String(b.ticker))),
    transactions: [...(p.transactions || [])].sort((a, b) => String(a.id).localeCompare(String(b.id))),
  })),
});
const compareVaultDeep = (a, b) => stableStringify(canonicalVaultForCompare(a)) === stableStringify(canonicalVaultForCompare(b));
const raceWithTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
]);
const defaultViewStates = () => ({ overviewOpen: true, chartsOpen: true, summaryOpen: true, statsOpen: true, aboutOpen: false });
const readRawLocalItem = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const migrationUiPrefs = (viewStates, vault) => {
  const vs = defaultViewStates();
  const raw = viewStates && typeof viewStates === 'object' && !Array.isArray(viewStates) ? viewStates : {};
  for (const k of ['overviewOpen', 'chartsOpen', 'summaryOpen', 'statsOpen', 'aboutOpen']) {
    if (typeof raw[k] === 'boolean') vs[k] = raw[k];
  }
  const ids = (vault?.portfolios || []).map((p) => p.id);
  let checked = Array.isArray(raw.checkedPortfolioIds)
    ? Array.from(new Set(raw.checkedPortfolioIds.filter((id) => typeof id === 'string' && ids.includes(id))))
    : [];
  if (checked.length === 0 && ids[0]) checked = [ids[0]];
  const active = typeof raw.activePortfolioId === 'string' && checked.includes(raw.activePortfolioId)
    ? raw.activePortfolioId
    : (checked[0] || null);
  return { viewStates: vs, activePortfolioId: active, checkedPortfolioIds: checked };
};
const normalizeUser = (u) => ({
  id: u.id,
  email: u.email,
  name: (u.user_metadata?.full_name || u.email || '').split(' ')[0],
  avatar: u.user_metadata?.avatar_url,
});

const App = () => {
  // --- Search ---
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [fetchError, setFetchError] = useState(null);

  // --- Portfolio ---
  const [selectedAssets, setSelectedAssets] = useState({});
  const [transactions, setTransactions] = useState([]);

  // --- Simulation ---
  const [priceCache, setPriceCache] = useState(null);
  const [chartData, setChartData] = useState([]);
  const [stats, setStats] = useState([]);
  const [isSimulating, setIsSimulating] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [hiddenSeries, setHiddenSeries] = useState(new Set());
  const [showMarkers, setShowMarkers] = useState(true);
  const [hiddenAssets, setHiddenAssets] = useState(new Set());
  const [chartPage, setChartPage] = useState(0); // 0 = net worth, 1 = performance, 2 = line, 3 = pie, 4 = deposits vs value, 5 = returns by asset, 6 = asset price
  const CHART_PAGES = 8;
  const CHART_CATEGORIES = { all: [0, 3, 4], stocks: [1, 2, 5, 6], bank: [7] };
  const [chartCategory, setChartCategory] = useState('all');
  const categoryPages = CHART_CATEGORIES[chartCategory];
  const CHART_RANGES = ['24H', '1W', '1M', '6M', '12M', 'YTD', '5Y', 'ALL'];
  const [chartRange, setChartRange] = useState('ALL');
  const [priceAssetIdx, setPriceAssetIdx] = useState(0);
  const [liveQuotes, setLiveQuotes] = useState({});  // { ticker: { price, date } }
  const [pieMode, setPieMode] = useState(0); // 0 = allocation, 1 = return
  const [perfMode, setPerfMode] = useState(0); // 0 = %, 1 = $
  const [dark, setDark] = useState(false);

  // --- Currency ---
  const [displayCurrency, setDisplayCurrency] = useState('EUR');
  const [assetCurrencies, setAssetCurrencies] = useState({});  // { ticker: 'USD' | 'EUR' | ... }
  const [exchangeRates, setExchangeRates] = useState([]);      // [{ date, rate }] — EURUSD rate per day
  const exchangeRateMap = useMemo(() => {
    const m = new Map();
    exchangeRates.forEach((e) => m.set(e.date, e.rate));
    return m;
  }, [exchangeRates]);
  // Keep the module-level formatter in sync
  _displayCurrency = displayCurrency;

  // --- Modal ---
  const [modalMode, setModalMode] = useState(null);           // 'buy' | 'sell' | 'deposit' | 'withdraw' | 'edit' | 'import' | 'insights' | null
  const [stagedAsset, setStagedAsset] = useState(null);       // { symbol, name } — buy step 2
  const [sellTicker, setSellTicker] = useState(null);         // ticker — sell step 2
  const [modalAmount, setModalAmount] = useState(DEFAULT_AMOUNT);
  const [modalDate, setModalDate] = useState(fiveYearsAgo.toISOString().split('T')[0]);
  const [modalPrice, setModalPrice] = useState(null);          // null = closing price, number = custom
  const [modalInputMode, setModalInputMode] = useState('amount'); // 'amount' | 'shares'
  const [modalShares, setModalShares] = useState('');
  const [editingTx, setEditingTx] = useState(null);           // tx being edited
  const [modalPortfolioId, setModalPortfolioId] = useState(null); // per-modal portfolio override
  const [importText, setImportText] = useState('');
  const [aiImportRows, setAiImportRows] = useState(null);  // parsed rows from AI file import
  const [importAiStatus, setImportAiStatus] = useState(null); // 'loading' | 'error:msg' | null
  const [importConsolidate, setImportConsolidate] = useState(false); // merge all rows into one net transaction
  const [quickAddText, setQuickAddText] = useState('');
  const [quickAddStatus, setQuickAddStatus] = useState(null); // 'processing' | 'error:msg' | null
  const [quickAddPreview, setQuickAddPreview] = useState(null); // { ticker, name, type, amount, date }
  const [quickAddVerify, setQuickAddVerify] = useState(true);
  const [aiInsights, setAiInsights] = useState(null);         // AI generated insights
  const [isGeneratingInsights, setIsGeneratingInsights] = useState(false);

  // --- Auth & Sync ---
  const [user, setUser] = useState(null);
  const [portfolioId, setPortfolioId] = useState(null);
  const [portfolios, setPortfolios] = useState([]);
  const [checkedPortfolioIds, setCheckedPortfolioIds] = useState(new Set());
  const [portfolioSwitcherOpen, setPortfolioSwitcherOpen] = useState(false);
  const [newPortfolioName, setNewPortfolioName] = useState('');
  const [renamingPortfolioId, setRenamingPortfolioId] = useState(null);
  const [renamingPortfolioName, setRenamingPortfolioName] = useState('');
  const isHydratingRef = useRef(false);

  const [colorPickerTicker, setColorPickerTicker] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [overviewOpen, setOverviewOpen] = useState(true);
  const [chartsOpen, setChartsOpen] = useState(true);
  const [summaryOpen, setSummaryOpen] = useState(true);
  const [statsOpen, setStatsOpen] = useState(true);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [addTxOpen, setAddTxOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareStatus, setShareStatus] = useState(null); // 'capturing' | 'done' | 'error' | null
  const [shareResult, setShareResult] = useState(null); // { url, blob }
  const [deletedTx, setDeletedTx] = useState(null); // For undo functionality
  const [undoTimer, setUndoTimer] = useState(null);
  const [undoPending, setUndoPending] = useState(false);

  // --- E2E auth / boot / sync ---
  const [authPhase, setAuthPhase] = useState('checking');
  const [bootState, setBootState] = useState(null);
  const [offline, setOffline] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [unlockMode, setUnlockMode] = useState('passphrase');
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [unlockRecovery, setUnlockRecovery] = useState('');
  const [unlockError, setUnlockError] = useState(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [bootError, setBootError] = useState(null); // { type, message }
  const [blockingOverlay, setBlockingOverlay] = useState(null); // { type, ... }
  const [setupState, setSetupState] = useState(null);
  const [accountMode, setAccountMode] = useState(null);
  const [accountChoiceBusy, setAccountChoiceBusy] = useState(false);
  const [accountChoiceError, setAccountChoiceError] = useState(null);
  const [apiKeys, setApiKeys] = useState([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [revealedKey, setRevealedKey] = useState(null);
  const [keyCopied, setKeyCopied] = useState(false);
  const [apiKeysBusy, setApiKeysBusy] = useState(false);
  const [apiKeysError, setApiKeysError] = useState(null);
  const [securityOpen, setSecurityOpen] = useState(false);
  const [credModal, setCredModal] = useState(null);
  const [incompleteRestore, setIncompleteRestore] = useState(null);
  const [guestDamaged, setGuestDamaged] = useState(false);
  const [guestInvalidNotice, setGuestInvalidNotice] = useState(null);
  const [leftoverInfo, setLeftoverInfo] = useState(null);
  const [overLimitState, setOverLimitState] = useState(null);
  const [cacheDamagedNotice, setCacheDamagedNotice] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState(null);
  const [forceResetPending, setForceResetPending] = useState(null); // recovery-unlock new credentials after verification
  const [credentialVerification, setCredentialVerification] = useState(null);
  const [editError, setEditError] = useState(null);
  const [priceTouched, setPriceTouched] = useState(false);
  const [uiNotice, setUiNotice] = useState(null);
  const [settingsRecoveryDraft, setSettingsRecoveryDraft] = useState(null);
  const [settingsError, setSettingsError] = useState(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsCurrentPass, setSettingsCurrentPass] = useState('');
  const [settingsNewPass, setSettingsNewPass] = useState('');
  const [settingsNewConfirm, setSettingsNewConfirm] = useState('');
  const [settingsCurrentRecovery, setSettingsCurrentRecovery] = useState('');
  const [settingsRecoveryReentry, setSettingsRecoveryReentry] = useState('');
  const [forcePass, setForcePass] = useState('');
  const [forceConfirm, setForceConfirm] = useState('');
  const [forceRecoveryNew, setForceRecoveryNew] = useState(null);
  const [forceRecoveryInput, setForceRecoveryInput] = useState('');
  const [forceStep, setForceStep] = useState('passphrase');
  const [forceError, setForceError] = useState(null);
  const [forceBusy, setForceBusy] = useState(false);

  const chartRef = useRef(null);
  const statsRef = useRef(null);
  const tableRef = useRef(null);
  const overviewRef = useRef(null);
  const historyRef = useRef(null);
  const [overviewHeight, setOverviewHeight] = useState(0);
  const [statsHeight, setStatsHeight] = useState(0);
  const statsOpenHeightRef = useRef(0);

  const colorIdx = useRef(0);
  const fetchedRangesRef = useRef({});  // { ticker: startDate } — tracks what we've already fetched
  const livePriceCacheRef = useRef(null);
  const hydratingUserRef = useRef(null);
  const undoPendingRef = useRef(false);

  // --- E2E engine refs ---
  const vaultRef = useRef(null);
  const sessionRef = useRef({ dekKey: null, keys: null });
  const accountModeRef = useRef(null);
  const epochRef = useRef(0);
  const userIdRef = useRef(null);
  const profilePrefsRef = useRef({ dark_mode: false, display_currency: 'EUR' });
  const profileDirtyRef = useRef(false);
  const ownedLocalKeysRef = useRef([]);
  const baseVersionRef = useRef(0);
  const baseRef = useRef(null);
  const lastSentRef = useRef(null);
  const pendingSnapshotRef = useRef(null);
  const dirtyRef = useRef(false);
  const unsentRef = useRef(false);
  const inFlightRef = useRef(false);
  const inFlightPromiseRef = useRef(null);
  const editSeqRef = useRef(0);
  const saveTimerRef = useRef(null);
  const retryTimerRef = useRef(null);
  const backoffMsRef = useRef(5000);
  const lastAttemptRef = useRef(0);
  const overlayRef = useRef(null);
  const offlineRef = useRef(false);
  const uiPrefsRef = useRef({ viewStates: defaultViewStates(), activePortfolioId: null, checkedPortfolioIds: [] });
  const checkedIdsRef = useRef(new Set());
  const activePidRef = useRef(null);
  const portfoliosRef = useRef([]);
  const guestHydratedRef = useRef(false);
  const guestWriteArmedRef = useRef(false);
  const guestStoreDamagedRef = useRef(false);
  const guestRawRef = useRef(null);
  const guestStateRef = useRef({ transactions: [], selectedAssets: {}, hiddenAssets: new Set(), displayCurrency: 'EUR', viewStates: defaultViewStates(), colorIdx: 0 });
  const guestInvalidRowsRef = useRef([]);
  const bootedUserRef = useRef('__none__');
  const bootRunRef = useRef(0);
  const voluntarySignOutRef = useRef(false);
  const lastCacheSigRef = useRef(null);
  const cacheRef = useRef(null);
  const cacheStatusRef = useRef('absent');
  const authReadyRef = useRef(false);
  const userRef = useRef(null);
  const pendingBootOptsRef = useRef(null);
  const resolveAuthRef = useRef(null);
  const authFallbackBlockedRef = useRef(false);
  const undoTimerRef = useRef(null);
  const deletedTxRef = useRef(null);
  const syncingRef = useRef(false);
  const validationNormalizedRef = useRef(false);
  const reclaimingRef = useRef(false);
  const authPhaseRef = useRef('checking');
  const cleanSnapshotRef = useRef(null);
  const guestLastSigRef = useRef(null);
  const lastWrittenVaultSigRef = useRef(null);
  const clientProfileRef = useRef({ dark_mode: false, display_currency: 'EUR' });
  const localKeysNoticeRef = useRef(false);
  const bootResolvedRef = useRef(false);
  const draftKeysRef = useRef(null);
  const forceResetRef = useRef(null);
  const forceKeysWrittenRef = useRef(null);
  const forceSendRef = useRef(null);
  const overwriteRef = useRef(null);
  const rollbackRestoreRef = useRef(null);
  const overLimitIntentRef = useRef(null);
  const overLimitResumeRef = useRef(null);
  const recreateWithKeysRef = useRef(null);

  // ─── E2E core helpers / sync engine ───────────────────────────────────────

  const changePhase = useCallback((phase) => {
    authPhaseRef.current = phase;
    setAuthPhase(phase);
  }, []);

  const setOfflineFlag = useCallback((v) => {
    offlineRef.current = !!v;
    setOffline(!!v);
  }, []);

  const setOverlayState = useCallback((ov) => {
    overlayRef.current = ov;
    setBlockingOverlay(ov);
    if (ov && ov.type === 'over-limit') setOverLimitState(ov);
  }, []);

  const applyViewStates = useCallback((vs) => {
    const d = defaultViewStates();
    const v = isPlainObj(vs) ? vs : {};
    setOverviewOpen(typeof v.overviewOpen === 'boolean' ? v.overviewOpen : d.overviewOpen);
    setChartsOpen(typeof v.chartsOpen === 'boolean' ? v.chartsOpen : d.chartsOpen);
    setSummaryOpen(typeof v.summaryOpen === 'boolean' ? v.summaryOpen : d.summaryOpen);
    setStatsOpen(typeof v.statsOpen === 'boolean' ? v.statsOpen : d.statsOpen);
    setAboutOpen(typeof v.aboutOpen === 'boolean' ? v.aboutOpen : d.aboutOpen);
  }, []);

  const currentViewStates = useCallback(() => ({
    overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen,
  }), [overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen]);

  const resetSensitiveState = useCallback(({ keepUser = false, keepPrefs = false } = {}) => {
    epochRef.current += 1;
    clearTimeout(saveTimerRef.current); saveTimerRef.current = null;
    clearTimeout(retryTimerRef.current); retryTimerRef.current = null;
    clearTimeout(undoTimerRef.current); undoTimerRef.current = null;
    sessionRef.current = { dekKey: null, keys: null };
    accountModeRef.current = null;
    vaultRef.current = null;
    baseVersionRef.current = 0;
    baseRef.current = null;
    lastSentRef.current = null;
    pendingSnapshotRef.current = null;
    cleanSnapshotRef.current = null;
    dirtyRef.current = false;
    unsentRef.current = false;
    inFlightRef.current = false;
    inFlightPromiseRef.current = null;
    editSeqRef.current = 0;
    backoffMsRef.current = 5000;
    lastAttemptRef.current = 0;
    overlayRef.current = null;
    setBlockingOverlay(null);
    setOverLimitState(null);
    setCredModal(null);
    setIncompleteRestore(null);
    setCredentialVerification(null);
    setForceResetPending(null);
    forceResetRef.current = null;
    forceKeysWrittenRef.current = null;
    forceSendRef.current = null;
    overwriteRef.current = null;
    rollbackRestoreRef.current = null;
    overLimitIntentRef.current = null;
    overLimitResumeRef.current = null;
    profilePrefsRef.current = { dark_mode: false, display_currency: 'EUR' };
    profileDirtyRef.current = false;
    undoPendingRef.current = false;
    ownedLocalKeysRef.current = [];
    clientProfileRef.current = { dark_mode: false, display_currency: 'EUR' };
    validationNormalizedRef.current = false;
    localKeysNoticeRef.current = false;
    bootResolvedRef.current = false;
    draftKeysRef.current = null;
    reclaimingRef.current = false;
    guestLastSigRef.current = null;
    lastWrittenVaultSigRef.current = null;
    lastCacheSigRef.current = null;
    pendingBootOptsRef.current = null;
    authFallbackBlockedRef.current = false;
    voluntarySignOutRef.current = false;
    setShareStatus(null);
    setSettingsCurrentPass(''); setSettingsNewPass(''); setSettingsNewConfirm('');
    setSettingsCurrentRecovery(''); setSettingsRecoveryReentry(''); setSettingsRecoveryDraft(null);
    setSettingsError(null); setSettingsBusy(false);
    setForcePass(''); setForceConfirm(''); setForceRecoveryNew(null); setForceRecoveryInput('');
    setForceStep('passphrase'); setForceError(null); setForceBusy(false);
    setSecurityOpen(false);
    setSettingsMsg(null);
    setAccountMode(null);
    setAccountChoiceBusy(false);
    setAccountChoiceError(null);
    setApiKeys([]);
    setNewKeyName('');
    setRevealedKey(null);
    setKeyCopied(false);
    setApiKeysBusy(false);
    setApiKeysError(null);
    setSetupState(null);
    setCacheDamagedNotice(false);
    setCacheStatusAndRef('absent', null);
    setUnlockError(null);
    setUnlockBusy(false);
    setUnlockPassphrase('');
    setUnlockRecovery('');
    setUnlockMode('passphrase');
    setOfflineFlag(false);
    setOfflineMode(false);
    setBootState(null);
    setBootError(null);
    setLeftoverInfo(null);
    setUiNotice(null);
    setEditError(null);
    setPriceTouched(false);
    isHydratingRef.current = true;
    hydratingUserRef.current = null;
    guestHydratedRef.current = false;
    guestWriteArmedRef.current = false;
    guestStoreDamagedRef.current = false;
    guestRawRef.current = null;
    guestInvalidRowsRef.current = [];
    setGuestDamaged(false);
    setGuestInvalidNotice(null);
    guestStateRef.current = { transactions: [], selectedAssets: {}, hiddenAssets: new Set(), displayCurrency: 'EUR', viewStates: defaultViewStates(), colorIdx: 0 };
    validationNormalizedRef.current = false;
    setTransactions([]);
    setSelectedAssets({});
    setHiddenAssets(new Set());
    setPortfolios([]);
    portfoliosRef.current = [];
    setCheckedPortfolioIds(new Set());
    checkedIdsRef.current = new Set();
    setPortfolioId(null);
    activePidRef.current = null;
    setPriceCache(null);
    livePriceCacheRef.current = null;
    setChartData([]);
    setStats([]);
    setAssetCurrencies({});
    setExchangeRates([]);
    setLiveQuotes({});
    fetchedRangesRef.current = {};
    colorIdx.current = 0;
    setIsSearching(false);
    setIsSimulating(false);
    setIsGeneratingInsights(false);
    setOverviewOpen(true);
    setChartsOpen(true);
    setSummaryOpen(true);
    setStatsOpen(true);
    setAboutOpen(false);
    setAiInsights(null);
    setShareResult(null);
    setShareStatus(null);
    setShareOpen(false);
    setImportText('');
    setImportConsolidate(false);
    setAiImportRows(null);
    setImportAiStatus(null);
    setQuickAddText('');
    setQuickAddPreview(null);
    setQuickAddVerify(true);
    setQuickAddStatus(null);
    setDeletedTx(null);
    deletedTxRef.current = null;
    setUndoPending(false);
    setUndoTimer(null);
    setEditingTx(null);
    setStagedAsset(null);
    setSellTicker(null);
    setSearchQuery('');
    setSearchResults([]);
    setModalPortfolioId(null);
    setPortfolioSwitcherOpen(false);
    setHistoryOpen(true);
    setAddTxOpen(false);
    setHiddenSeries(new Set());
    setShowMarkers(true);
    setModalAmount(DEFAULT_AMOUNT);
    setModalPrice(null);
    setModalShares('');
    setModalDate(fiveYearsAgo.toISOString().split('T')[0]);
    setModalInputMode('amount');
    setSidebarOpen(true);
    setChartPage(0);
    setChartCategory('all');
    setChartRange('ALL');
    setPieMode(0);
    setPerfMode(0);
    setPriceAssetIdx(0);
    setFetchError(null);
    setIsSigningOut(false);
    setRenamingPortfolioName('');
    setRenamingPortfolioId(null);
    setNewPortfolioName('');
    setColorPickerTicker(null);
    setModalMode(null);
    if (!keepPrefs) {
      setDark(false);
      setDisplayCurrency('EUR');
      _displayCurrency = 'EUR';
    }
    if (!keepUser) {
      userRef.current = null;
      setUser(null);
    }
  }, [setOfflineFlag, setOverlayState]);

  function setCacheStatusAndRef(status, cache) {
    cacheStatusRef.current = status;
    cacheRef.current = cache || null;
  }

  const currentCacheDoc = useCallback((overrides = {}) => {
    const keys = sessionRef.current.keys;
    const clean = cleanSnapshotRef.current;
    const pending = !!overrides.pending;
    const base = {
      keys,
      profile: { dark_mode: !!profilePrefsRef.current.dark_mode, display_currency: profilePrefsRef.current.display_currency === 'USD' ? 'USD' : 'EUR' },
      profileDirty: !!profileDirtyRef.current,
      pending,
      baseVersion: baseVersionRef.current,
      version: baseVersionRef.current,
      nonce: clean?.nonce || '',
      ciphertext: clean?.ciphertext || '',
      base: baseRef.current,
      lastSent: null,
      ownedLocalKeys: Array.isArray(ownedLocalKeysRef.current) ? [...ownedLocalKeysRef.current] : [],
    };
    return { ...base, ...overrides, keys };
  }, []);

  const writeCacheDoc = useCallback((doc, { allowDamaged = false } = {}) => {
    const uid = userIdRef.current;
    if (!uid) return { ok: false };
    if (cacheStatusRef.current === 'damaged' && !allowDamaged) return { ok: false };
    const res = writeVaultCache(uid, doc);
    if (res.ok) {
      cacheStatusRef.current = 'ok';
      cacheRef.current = doc;
      lastCacheSigRef.current = JSON.stringify([doc.baseVersion, doc.version, doc.nonce, doc.ciphertext, doc.base, doc.lastSent, doc.pending]);
    } else {
      setUiNotice('Local backup unavailable — your encrypted cache could not be saved on this device.');
    }
    return res;
  }, []);

  const writePendingCacheDoc = useCallback((snapshot, overrides = {}) => {
    if (!sessionRef.current.keys) return { ok: false };
    const doc = currentCacheDoc({
      pending: true,
      baseVersion: baseVersionRef.current,
      version: snapshot.version,
      nonce: snapshot.nonce,
      ciphertext: snapshot.ciphertext,
      base: baseRef.current,
      lastSent: lastSentRef.current,
      ...overrides,
    });
    return writeCacheDoc(doc);
  }, [currentCacheDoc, writeCacheDoc]);

  const writeCleanCacheDoc = useCallback((overrides = {}) => {
    if (!sessionRef.current.keys) return { ok: false };
    const clean = cleanSnapshotRef.current || pendingSnapshotRef.current;
    if (!clean) return { ok: false };
    const doc = currentCacheDoc({
      pending: false,
      baseVersion: baseVersionRef.current,
      version: baseVersionRef.current,
      nonce: clean.nonce,
      ciphertext: clean.ciphertext,
      base: baseRef.current,
      lastSent: null,
      ...overrides,
    });
    return writeCacheDoc(doc);
  }, [currentCacheDoc, writeCacheDoc]);

  const refreshCachedKeys = useCallback((keys) => {
    if (!keys) return;
    sessionRef.current.keys = keys;
    if (cacheStatusRef.current === 'ok' && cacheRef.current) {
      const doc = { ...cacheRef.current, keys };
      const res = writeVaultCache(userIdRef.current, doc);
      if (res.ok) cacheRef.current = doc;
    }
  }, []);

  const updateCacheProfile = useCallback(() => {
    if (cacheStatusRef.current !== 'ok' || !cacheRef.current) return;
    const doc = {
      ...cacheRef.current,
      profile: { dark_mode: !!profilePrefsRef.current.dark_mode, display_currency: profilePrefsRef.current.display_currency === 'USD' ? 'USD' : 'EUR' },
      profileDirty: !!profileDirtyRef.current,
    };
    const res = writeVaultCache(userIdRef.current, doc);
    if (res.ok) cacheRef.current = doc;
  }, []);

  const hydrateFromVaultDoc = useCallback((vault, checkedList, activePid) => {
    const vps = Array.isArray(vault?.portfolios) ? vault.portfolios : [];
    const checkedSet = new Set((checkedList || []).filter((id) => vps.some((p) => p.id === id)));
    if (checkedSet.size === 0 && vps[0]) checkedSet.add(vps[0].id);
    if (!activePid || !checkedSet.has(activePid)) activePid = [...checkedSet][0] || null;
    portfoliosRef.current = vps;
    checkedIdsRef.current = checkedSet;
    activePidRef.current = activePid;
    setPortfolios(vps.map((p) => ({ id: p.id, name: p.name })));
    setCheckedPortfolioIds(checkedSet);
    setPortfolioId(activePid);
    const sa = {};
    const hidden = new Set();
    const txs = [];
    vps.forEach((p) => {
      if (!checkedSet.has(p.id)) return;
      (p.assets || []).forEach((a) => {
        if (!sa[a.ticker]) sa[a.ticker] = { name: a.name, color: a.color };
        if (a.hidden) hidden.add(a.ticker);
      });
    });
    vps.forEach((p) => {
      if (!checkedSet.has(p.id)) return;
      (p.transactions || []).forEach((tx) => {
        txs.push({ ...tx, portfolioId: p.id });
        if (!sa[tx.ticker]) {
          sa[tx.ticker] = tx.ticker === CASH_TICKER
            ? { name: 'Bank Account', color: '#6366f1' }
            : { name: tx.ticker, color: COLORS[0] };
        }
      });
    });
    setTransactions(txs);
    setSelectedAssets(sa);
    setHiddenAssets(hidden);
    colorIdx.current = Object.keys(sa).filter((t) => t !== CASH_TICKER).length;
    setPriceCache(null);
    livePriceCacheRef.current = null;
    setChartData([]);
    setStats([]);
    setAssetCurrencies({});
    setExchangeRates([]);
    setLiveQuotes({});
    fetchedRangesRef.current = {};
    return { checkedSet, activePid };
  }, []);

  const uiPrefsForVault = useCallback((vault, overrideViewStates = null) => {
    const uid = userIdRef.current;
    const vps = Array.isArray(vault?.portfolios) ? vault.portfolios : [];
    const ids = new Set(vps.map((p) => p.id));
    let prefs = uid ? readUiPrefs(uid) : { viewStates: defaultViewStates(), activePortfolioId: null, checkedPortfolioIds: [] };
    prefs = {
      viewStates: overrideViewStates || prefs.viewStates,
      activePortfolioId: prefs.activePortfolioId,
      checkedPortfolioIds: (prefs.checkedPortfolioIds || []).filter((id) => ids.has(id)),
    };
    if (prefs.checkedPortfolioIds.length === 0 && vps[0]) prefs.checkedPortfolioIds = [vps[0].id];
    if (!prefs.activePortfolioId || !prefs.checkedPortfolioIds.includes(prefs.activePortfolioId)) {
      prefs.activePortfolioId = prefs.checkedPortfolioIds[0] || null;
    }
    uiPrefsRef.current = prefs;
    if (uid) writeUiPrefs(uid, prefs);
    applyViewStates(prefs.viewStates);
    return prefs;
  }, [applyViewStates]);

  const persistUiPrefsNow = useCallback(() => {
    const uid = userIdRef.current;
    if (!uid) return;
    const prefs = {
      viewStates: {
        overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen,
      },
      activePortfolioId: activePidRef.current,
      checkedPortfolioIds: [...checkedIdsRef.current],
    };
    uiPrefsRef.current = prefs;
    writeUiPrefs(uid, prefs);
  }, [overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen]);

  const prepareUser = useCallback((mode) => {
    setTransactions([]);
    setSelectedAssets({});
    setHiddenAssets(new Set());
    setPriceCache(null);
    livePriceCacheRef.current = null;
    setChartData([]);
    setStats([]);
    setAssetCurrencies({});
    setExchangeRates([]);
    setLiveQuotes({});
    setLiveQuotes({});
    fetchedRangesRef.current = {};
    colorIdx.current = 0;
    guestHydratedRef.current = false;
    guestWriteArmedRef.current = false;
    guestStoreDamagedRef.current = false;
    guestRawRef.current = null;
    guestInvalidRowsRef.current = [];
    setGuestDamaged(false);
    setGuestInvalidNotice(null);
    isHydratingRef.current = true;
    if (mode === 'guest') {
      hydratingUserRef.current = 'guest';
      const res = getGuestLocalPortfolio();
      let data = null;
      if (res.status === 'ok') data = res.data;
      else if (res.status === 'unreadable') {
        guestStoreDamagedRef.current = true;
        guestRawRef.current = res.raw;
        setGuestDamaged(true);
      }
      const gdata = data || {};
      let darkV = false;
      try { darkV = localStorage.getItem('investo-dark') === 'true'; } catch { /* ignore */ }
      let displayCur = 'EUR';
      if (gdata.displayCurrency === 'EUR' || gdata.displayCurrency === 'USD') displayCur = gdata.displayCurrency;
      else {
        try {
          const g = localStorage.getItem('investo-currency');
          if (g === 'EUR' || g === 'USD') displayCur = g;
        } catch { /* ignore */ }
      }
      const vs = defaultViewStates();
      if (isPlainObj(gdata.viewStates)) {
        for (const k of Object.keys(vs)) if (typeof gdata.viewStates[k] === 'boolean') vs[k] = gdata.viewStates[k];
      }
      setDark(darkV);
      _displayCurrency = displayCur;
      setDisplayCurrency(displayCur);
      applyViewStates(vs);
      const assetObj = isPlainObj(gdata.selectedAssets) ? gdata.selectedAssets : {};
      const rawTxs = Array.isArray(gdata.transactions) ? gdata.transactions : [];
      const loadedTxs = rawTxs.map((tx) => {
        if (!isPlainObj(tx)) return tx;
        const d = coerceLegacyDate(tx.date);
        if (d !== tx.date) return { ...tx, date: d };
        return tx;
      });
      const hiddenSet = new Set(Array.isArray(gdata.hiddenAssets) ? gdata.hiddenAssets.filter((x) => typeof x === 'string') : []);
      setSelectedAssets(assetObj);
      setTransactions(loadedTxs);
      setHiddenAssets(hiddenSet);
      const invalidRows = [];
      loadedTxs.forEach((tx, idx) => {
        const v = sanitizeTx(tx);
        if (!v.ok) invalidRows.push({ index: idx, id: tx?.id, ticker: tx?.ticker, date: tx?.date, error: v.error });
      });
      guestInvalidRowsRef.current = invalidRows;
      if (invalidRows.length > 0 && data) {
        setGuestInvalidNotice({ count: invalidRows.length, rows: invalidRows });
      }
      guestStateRef.current = {
        transactions: loadedTxs,
        selectedAssets: assetObj,
        hiddenAssets: hiddenSet,
        displayCurrency: displayCur,
        viewStates: vs,
        colorIdx: 0,
      };
      guestLastSigRef.current = data ? JSON.stringify(guestDocFromState(loadedTxs, assetObj, hiddenSet, displayCur, vs, 0)) : null;
      guestHydratedRef.current = true;
      guestWriteArmedRef.current = res.status === 'ok';
      isHydratingRef.current = false;
      return;
    }
    hydratingUserRef.current = userIdRef.current;
    setDark(false);
    _displayCurrency = 'EUR';
    setDisplayCurrency('EUR');
    applyViewStates(defaultViewStates());
    isHydratingRef.current = false;
  }, [applyViewStates]);

  const guestDocFromState = (txs, assets, hidden, currency, vs, cIdx) => ({
    transactions: txs,
    selectedAssets: assets,
    colorIdx: cIdx,
    hiddenAssets: hidden instanceof Set ? [...hidden] : Array.isArray(hidden) ? hidden : [],
    displayCurrency: currency,
    viewStates: vs,
  });

  const writeGuestDocument = useCallback((doc) => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(doc));
      guestLastSigRef.current = JSON.stringify(doc);
      return true;
    } catch (e) {
      console.error('Failed to save guest data:', e);
      return false;
    }
  }, []);

  const buildGuestDocFromRefs = useCallback((patch = {}) => {
    const g = { ...guestStateRef.current, ...patch };
    return guestDocFromState(
      g.transactions,
      g.selectedAssets,
      g.hiddenAssets,
      g.displayCurrency,
      g.viewStates,
      g.colorIdx,
    );
  }, []);

  const persistGuestDocumentNow = useCallback((patch = {}, { mergeUndo = false } = {}) => {
    let doc = buildGuestDocFromRefs(patch);
    if (mergeUndo && undoPendingRef.current && deletedTxRef.current) {
      const d = deletedTxRef.current;
      if (!doc.transactions.some((t) => t.id === d.tx.id)) doc = { ...doc, transactions: [...doc.transactions, d.tx] };
      if (d.removedAsset && !doc.selectedAssets[d.tx.ticker]) {
        doc = { ...doc, selectedAssets: { ...doc.selectedAssets, ...d.removedAsset } };
      }
    }
    return writeGuestDocument(doc);
  }, [buildGuestDocFromRefs, writeGuestDocument]);

  const armGuestWriteIfAllowed = useCallback(() => {
    if (authPhaseRef.current !== 'guest' || !guestHydratedRef.current) return false;
    if (guestStoreDamagedRef.current) return false;
    guestWriteArmedRef.current = true;
    return true;
  }, []);

  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    unsentRef.current = true;
    editSeqRef.current += 1;
    scheduleSaveRef.current?.();
  }, []);

  // Assign later so the stable sync callbacks can call into the latest scheduler.
  const scheduleSaveRef = useRef(null);

  const clearSyncTimers = useCallback(() => {
    clearTimeout(saveTimerRef.current); saveTimerRef.current = null;
    clearTimeout(retryTimerRef.current); retryTimerRef.current = null;
  }, []);

  const isValidSession = useCallback(() => {
    if (!supabase || !userIdRef.current || !vaultRef.current) return false;
    if (accountModeRef.current === 'regular') return true;
    return !!sessionRef.current.dekKey && !!sessionRef.current.keys;
  }, []);

  const canAutoSave = useCallback(() => {
    const ov = overlayRef.current;
    if (!ov) return true;
    return !['conflict', 'missing', 'rollback', 'terminal', 'rekeyed', 'missing-keys', 'cache-mismatch', 'vault-unavailable', 'format-corrupted', 'unreachable'].includes(ov.type);
  }, []);

  const mintSnapshot = useCallback(async (uid, baseVersion) => {
    const dek = sessionRef.current.dekKey;
    if (!dek || !vaultRef.current) return null;
    const version = baseVersion + 1;
    let snapshot;
    try {
      snapshot = await encryptVault(vaultRef.current, dek, vaultAad(uid, version));
    } catch (e) {
      if (String(e?.message || '').includes('plaintext exceeds')) {
        setOverlayState({ type: 'over-limit', stage: 'plaintext' });
        setUiNotice('Vault too large');
      } else {
        setUiNotice(e?.message || 'Could not encrypt vault');
        setOverlayState({ type: 'vault-unavailable', error: e?.message || 'Could not encrypt vault' });
      }
      return null;
    }
    const out = { version, nonce: snapshot.nonce, ciphertext: snapshot.ciphertext };
    if (snapshot.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
      pendingSnapshotRef.current = { ...out, editSeq: editSeqRef.current, overLimit: true };
      const written = writePendingCacheDoc(out);
      if (written.ok && editSeqRef.current === pendingSnapshotRef.current.editSeq) unsentRef.current = false;
      setOverlayState({ type: 'over-limit', stage: 'ciphertext' });
      setUiNotice('Vault too large');
      return null;
    }
    if (overlayRef.current && overlayRef.current.type === 'over-limit') setOverlayState(null);
    return out;
  }, [setOverlayState, writePendingCacheDoc]);

  const reconcileAfterFailedSave = useCallback(async (uid, epoch) => {
    if (!isValidSession()) return 'invalid';
    const res = await fetchVault(supabase, uid);
    if (epoch !== epochRef.current) return 'stale';
    if (!res.ok) return res.offline ? 'offline' : 'error';
    if (!res.row) { setOverlayState({ type: 'missing' }); return 'missing'; }
    const serverRef = { version: res.row.version, nonce: res.row.nonce, sha256: await sha256Hex(res.row.ciphertext) };
    if (epoch !== epochRef.current) return 'stale';
    const lastSent = lastSentRef.current;
    const base = baseRef.current;
    if (lastSent && refsEqualRef(serverRef, lastSent)) {
      baseVersionRef.current = serverRef.version;
      baseRef.current = serverRef;
      lastSentRef.current = null;
      pendingSnapshotRef.current = null;
      return 'matched-sent';
    }
    if (refsEqualRef(serverRef, base)) {
      pendingSnapshotRef.current = null;
      return 'matched-base';
    }
    setOverlayState({ type: 'conflict', serverVersion: res.row.version });
    return 'conflict';
  }, [isValidSession, setOverlayState]);

  function refsEqualRef(a, b) {
    return !!a && !!b && a.version === b.version && a.nonce === b.nonce && a.sha256 === b.sha256;
  }

  const scheduleRetry = useCallback(() => {
    clearTimeout(retryTimerRef.current);
    const delay = Math.max(0, lastAttemptRef.current + backoffMsRef.current - Date.now());
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      runSaveAttemptRef.current?.();
    }, delay);
    backoffMsRef.current = Math.min(60000, Math.max(1000, backoffMsRef.current * 2));
  }, []);

  const runSaveAttemptRef = useRef(null);

  const handleSaveOutcome = useCallback(async (result, snapshot, sentRef, seq, epoch, uid) => {
    if (epoch !== epochRef.current) return;
    inFlightRef.current = false;
    inFlightPromiseRef.current = null;
    const status = result?.status;
    if (status === 'saved') {
      baseVersionRef.current = snapshot.version;
      baseRef.current = sentRef;
      cleanSnapshotRef.current = snapshot;
      pendingSnapshotRef.current = null;
      lastSentRef.current = null;
      backoffMsRef.current = 5000;
      lastAttemptRef.current = 0;
      if (editSeqRef.current === seq) {
        dirtyRef.current = false;
        unsentRef.current = false;
      }
      writeCleanCacheDoc();
      setOverLimitState(null);
      if (overlayRef.current && overlayRef.current.type === 'over-limit') setOverlayState(null);
      if (dirtyRef.current || editSeqRef.current !== seq) scheduleSaveRef.current?.(0);
      return;
    }
    if (status === 'conflict') {
      setOverlayState({ type: 'conflict', serverVersion: result.serverVersion || 0 });
      return;
    }
    if (status === 'missing') {
      setOverlayState({ type: 'missing' });
      return;
    }
    if (status === 'terminal') {
      if (result.offline) {
        setOfflineFlag(true);
        lastAttemptRef.current = Date.now();
        scheduleRetry();
        return;
      }
      clearTimeout(retryTimerRef.current); retryTimerRef.current = null;
      setOverlayState({ type: 'terminal', error: result.error || 'Sync authorization failed' });
      return;
    }
    if (status === 'rekeyed') {
      setOverlayState({ type: 'rekeyed' });
      return;
    }
    // error / retryable
    if (result?.offline) setOfflineFlag(true);
    lastAttemptRef.current = Date.now();
    if (editSeqRef.current !== seq) {
      const outcome = await reconcileAfterFailedSave(uid, epoch);
      if (outcome === 'matched-sent' || outcome === 'matched-base') {
        backoffMsRef.current = 5000;
        lastAttemptRef.current = 0;
        scheduleSaveRef.current?.(0);
        return;
      }
      if (outcome === 'conflict' || outcome === 'missing' || outcome === 'stale') return;
    }
    scheduleRetry();
  }, [reconcileAfterFailedSave, scheduleRetry, setOfflineFlag, setOverlayState, writeCleanCacheDoc]);

  const runSaveAttempt = useCallback(async () => {
    if (inFlightRef.current) return;
    if (syncingRef.current) {
      if (accountModeRef.current === 'regular' && inFlightPromiseRef.current) return inFlightPromiseRef.current;
      return;
    }
    if (!isValidSession()) return;
    if (!canAutoSave()) return;
    if (overlayRef.current && overlayRef.current.type === 'over-limit' && !dirtyRef.current) return;
    const epoch = epochRef.current;
    const uid = userIdRef.current;
    if (!dirtyRef.current && !pendingSnapshotRef.current && !unsentRef.current) return;
    if (accountModeRef.current === 'regular') {
      if (lastAttemptRef.current && Date.now() < lastAttemptRef.current + backoffMsRef.current) return;
      syncingRef.current = true;
      const seq = editSeqRef.current;
      const task = (async () => {
        try {
          const res = await syncRegularVault(supabase, uid, vaultRef.current);
          if (epoch !== epochRef.current) return;
          if (res.ok) {
            backoffMsRef.current = 5000;
            lastAttemptRef.current = 0;
            setOfflineFlag(false);
            if (editSeqRef.current === seq) {
              dirtyRef.current = false;
              unsentRef.current = false;
            }
            if (dirtyRef.current || editSeqRef.current !== seq) scheduleSaveRef.current?.(0);
          } else if (res.offline) {
            setOfflineFlag(true);
            lastAttemptRef.current = Date.now();
            scheduleRetry();
          } else {
            setOverlayState({ type: 'terminal', error: res.error || 'Could not save changes' });
          }
        } catch (e) {
          if (epoch === epochRef.current) {
            if (e?.offline) {
              setOfflineFlag(true);
              lastAttemptRef.current = Date.now();
              scheduleRetry();
            } else {
              setOverlayState({ type: 'terminal', error: e?.message || 'Could not save changes' });
            }
          }
        } finally {
          syncingRef.current = false;
          if (inFlightPromiseRef.current === task) inFlightPromiseRef.current = null;
        }
      })();
      inFlightPromiseRef.current = task;
      await task;
      return;
    }
    const pendingIntent = overLimitResumeRef.current || overLimitIntentRef.current;
    if (pendingIntent) {
      if (!dirtyRef.current && !pendingSnapshotRef.current) return;
      overLimitResumeRef.current = null;
      overLimitIntentRef.current = null;
      syncingRef.current = true;
      try {
        if (pendingIntent.mode === 'overwrite') await overwriteRef.current?.(pendingIntent);
        else if (pendingIntent.mode === 'rollback') await rollbackRestoreRef.current?.(pendingIntent);
        else if (pendingIntent.mode === 'missing') await recreateWithKeysRef.current?.(uid, pendingIntent.keysRow, pendingIntent.extraPriorRefs || null, pendingIntent);
      } finally {
        syncingRef.current = false;
      }
      return;
    }
    // Respect backoff window for retries of the same pending snapshot.
    if (lastAttemptRef.current && Date.now() < lastAttemptRef.current + backoffMsRef.current && !dirtyRef.current && pendingSnapshotRef.current) return;
    syncingRef.current = true;
    try {
      const existing = pendingSnapshotRef.current;
      let snapshot;
      let seq;
      if (existing && !existing.overLimit && existing.editSeq === editSeqRef.current && !dirtyRef.current) {
        // No new edits since snapshot was minted: resend the same snapshot.
        snapshot = { version: existing.version, nonce: existing.nonce, ciphertext: existing.ciphertext };
        seq = existing.editSeq;
      } else if (existing && !existing.overLimit && existing.editSeq === editSeqRef.current && dirtyRef.current && existing.baseVersion === baseVersionRef.current) {
        snapshot = { version: existing.version, nonce: existing.nonce, ciphertext: existing.ciphertext };
        seq = existing.editSeq;
      } else {
        const baseV = baseVersionRef.current;
        snapshot = await mintSnapshot(uid, baseV);
        if (!snapshot) return;
        seq = editSeqRef.current;
        pendingSnapshotRef.current = { ...snapshot, editSeq: seq, baseVersion: baseV };
      }
      if (epoch !== epochRef.current) return;
      if (snapshot.version !== baseVersionRef.current + 1) return;
      if (snapshot.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        pendingSnapshotRef.current = { ...snapshot, editSeq: seq, overLimit: true, baseVersion: baseVersionRef.current };
        writePendingCacheDoc(snapshot);
        if (editSeqRef.current === seq) unsentRef.current = false;
        setOverlayState({ type: 'over-limit', stage: 'ciphertext' });
        return;
      }
      const digest = await sha256Hex(snapshot.ciphertext);
      if (epoch !== epochRef.current) return;
      const sentRef = { version: snapshot.version, nonce: snapshot.nonce, sha256: digest };
      // Ensure we have a durable local cache snapshot before/while sending.
      if (!existing || existing.nonce !== snapshot.nonce || existing.ciphertext !== snapshot.ciphertext) {
        const written = writePendingCacheDoc(snapshot);
        if (written.ok && editSeqRef.current === seq) unsentRef.current = false;
      }
      lastSentRef.current = sentRef;
      pendingSnapshotRef.current = { ...snapshot, editSeq: seq, baseVersion: baseVersionRef.current };
      // refresh cache lastSent reference
      if (cacheStatusRef.current === 'ok') writeCacheDoc({ ...currentCacheDoc({ pending: true, baseVersion: baseVersionRef.current, version: snapshot.version, nonce: snapshot.nonce, ciphertext: snapshot.ciphertext, lastSent: sentRef }) });
      inFlightRef.current = true;
      const p = saveVault(supabase, uid, baseVersionRef.current, snapshot, sentRef, sessionRef.current);
      inFlightPromiseRef.current = p;
      let result;
      try {
        result = await p;
      } catch (e) {
        result = { status: 'error', error: e?.message || 'Save failed', offline: true };
      }
      await handleSaveOutcome(result, snapshot, sentRef, seq, epoch, uid);
    } finally {
      syncingRef.current = false;
    }
  }, [canAutoSave, handleSaveOutcome, isValidSession, mintSnapshot, scheduleRetry, setOfflineFlag, setOverlayState, writePendingCacheDoc, writeCacheDoc, currentCacheDoc]);
  runSaveAttemptRef.current = runSaveAttempt;

  const scheduleSave = useCallback((delay = SAVE_DEBOUNCE_MS) => {
    if (authPhaseRef.current !== 'unlocked' || !isValidSession()) return;
    if (!canAutoSave()) return;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      runSaveAttemptRef.current?.();
    }, delay);
  }, [canAutoSave, isValidSession]);
  scheduleSaveRef.current = scheduleSave;

  const pushProfile = useCallback(async () => {
    if (authPhaseRef.current !== 'unlocked' || !supabase || !userIdRef.current) return;
    if (!profileDirtyRef.current) return;
    const epoch = epochRef.current;
    const uid = userIdRef.current;
    const sent = {
      dark_mode: !!profilePrefsRef.current.dark_mode,
      display_currency: profilePrefsRef.current.display_currency === 'USD' ? 'USD' : 'EUR',
    };
    const res = await updateProfileDb(supabase, uid, sent);
    if (epoch !== epochRef.current) return;
    if (res.ok) {
      const cur = profilePrefsRef.current;
      if (cur.dark_mode === sent.dark_mode && cur.display_currency === sent.display_currency) {
        profileDirtyRef.current = false;
        updateCacheProfile();
      } else {
        pushProfile();
      }
    } else if (res.missing) {
      await ensureProfileRow(supabase, uid);
      if (epoch === epochRef.current) pushProfile();
    }
  }, [updateCacheProfile]);

  const applyProfilePrefs = useCallback((prefs) => {
    profilePrefsRef.current = {
      dark_mode: !!prefs.dark_mode,
      display_currency: prefs.display_currency === 'USD' ? 'USD' : 'EUR',
    };
    setDark(profilePrefsRef.current.dark_mode);
    _displayCurrency = profilePrefsRef.current.display_currency;
    setDisplayCurrency(profilePrefsRef.current.display_currency);
  }, []);

  // ─── Persistence / sync lifecycle / boot ─────────────────────────────────

  const [isSigningOut, setIsSigningOut] = useState(false);

  const hydratePortfolios = useCallback((pids = [...checkedIdsRef.current], activePid = activePidRef.current) =>
    hydrateFromVaultDoc(vaultRef.current, pids, activePid), [hydrateFromVaultDoc]);

  const applyVaultDoc = useCallback((nextVault, { save = true, pids = null, activePid = null } = {}) => {
    const res = validateVault(nextVault);
    if (!res.ok) { setUiNotice(res.error || 'Invalid vault'); return false; }
    vaultRef.current = res.vault;
    const checked = pids ? [...pids] : [...checkedIdsRef.current];
    const active = activePid || (checked.includes(activePidRef.current) ? activePidRef.current : checked[0] || null);
    hydrateFromVaultDoc(res.vault, checked, active);
    if (save) markDirty();
    return true;
  }, [hydrateFromVaultDoc, markDirty]);

  const bumpPortfolio = (p, nowIso = new Date().toISOString()) => { p.updatedAt = nowIso; };

  // Guest local helpers
  const syncGuestRefsFromState = useCallback(() => {
    guestStateRef.current = {
      ...guestStateRef.current,
      transactions,
      selectedAssets,
      hiddenAssets,
      displayCurrency,
      viewStates: { overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen },
      colorIdx: colorIdx.current,
    };
  }, [transactions, selectedAssets, hiddenAssets, displayCurrency, overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen]);

  const guestCommitDelete = useCallback((payload) => {
    const gs = guestStateRef.current;
    const p = payload.portfolioId || null;
    const nextTxs = gs.transactions.filter((t) => !(t.id === payload.tx.id && (!p || t.portfolioId === p || t.portfolioId == null)));
    const stillUsed = nextTxs.some((t) => t.ticker === payload.tx.ticker);
    let nextAssets = gs.selectedAssets;
    if (!stillUsed && nextAssets[payload.tx.ticker]) {
      nextAssets = { ...nextAssets };
      delete nextAssets[payload.tx.ticker];
    }
    guestStateRef.current = { ...gs, transactions: nextTxs, selectedAssets: nextAssets };
    return guestStateRef.current;
  }, []);

  const mergeUndoIntoGuestDoc = useCallback((doc) => {
    if (!undoPendingRef.current || !deletedTxRef.current) return doc;
    const d = deletedTxRef.current;
    let txs = doc.transactions;
    if (!txs.some((t) => t.id === d.tx.id)) txs = [...txs, d.tx];
    let sa = doc.selectedAssets;
    if (d.removedAsset && !sa[d.tx.ticker]) sa = { ...sa, ...d.removedAsset };
    return { ...doc, transactions: txs, selectedAssets: sa };
  }, []);

  const persistGuestFromRefs = useCallback((patch = {}, { mergeUndo = true } = {}) => {
    const g = { ...guestStateRef.current, ...patch };
    let doc = guestDocFromState(g.transactions, g.selectedAssets, g.hiddenAssets, g.displayCurrency, g.viewStates, g.colorIdx);
    if (mergeUndo) doc = mergeUndoIntoGuestDoc(doc);
    return writeGuestDocument(doc);
  }, [mergeUndoIntoGuestDoc, writeGuestDocument]);

  // Commit a pending signed-in undo delete to vaultRef (timer, second delete, reflatten, portfolio delete).
  const commitPendingDeleteToVault = useCallback(({ save = true } = {}) => {
    if (!undoPendingRef.current || !deletedTxRef.current) return;
    const d = deletedTxRef.current;
    clearTimeout(undoTimerRef.current); undoTimerRef.current = null;
    undoPendingRef.current = false;
    deletedTxRef.current = null;
    setUndoPending(false); setDeletedTx(null); setUndoTimer(null);
    if (!vaultRef.current) return;
    const p = vaultRef.current.portfolios.find((x) => x.id === d.portfolioId);
    if (!p) return;
    p.transactions = p.transactions.filter((t) => t.id !== d.tx.id);
    if (!p.transactions.some((t) => t.ticker === d.tx.ticker)) {
      p.assets = p.assets.filter((a) => a.ticker !== d.tx.ticker);
    }
    bumpPortfolio(p);
    if (save) markDirty();
  }, [markDirty]);

  const cancelPendingUndo = useCallback(() => {
    clearTimeout(undoTimerRef.current); undoTimerRef.current = null;
    undoPendingRef.current = false;
    deletedTxRef.current = null;
    setUndoPending(false); setDeletedTx(null); setUndoTimer(null);
  }, []);

  // Per-device UI prefs (signed-in)
  const writeUiPrefsEffect = useCallback(() => {
    if (authPhaseRef.current !== 'unlocked' || !userIdRef.current) return;
    if (isHydratingRef.current) return;
    const prefs = {
      viewStates: { overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen },
      activePortfolioId: portfolioId,
      checkedPortfolioIds: [...checkedPortfolioIds],
    };
    uiPrefsRef.current = prefs;
    writeUiPrefs(userIdRef.current, prefs);
  }, [overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen, portfolioId, checkedPortfolioIds]);

  useEffect(() => { writeUiPrefsEffect(); }, [writeUiPrefsEffect]);

  // Guest persistence effect (verbatim untouched rows; merged undo doc)
  useEffect(() => {
    if (authPhase !== 'guest' || !guestHydratedRef.current || !guestWriteArmedRef.current || isHydratingRef.current) return;
    if (guestStoreDamagedRef.current) return;
    const doc = guestDocFromState(
      transactions,
      selectedAssets,
      hiddenAssets,
      displayCurrency,
      { overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen },
      colorIdx.current,
    );
    const merged = mergeUndoIntoGuestDoc(doc);
    guestStateRef.current = { ...guestStateRef.current, transactions, selectedAssets, hiddenAssets, displayCurrency, viewStates: doc.viewStates, colorIdx: colorIdx.current };
    writeGuestDocument(merged);
  }, [transactions, selectedAssets, hiddenAssets, displayCurrency, overviewOpen, chartsOpen, summaryOpen, statsOpen, aboutOpen, undoPending, mergeUndoIntoGuestDoc, writeGuestDocument]);

  // Flush local pending snapshot (Lock / visibility hidden / pagehide). Never sets lastSent.
  const mintTeardownSnapshot = useCallback(async () => {
    if (accountModeRef.current === 'regular') return { ok: true, skipped: true };
    if (!isValidSession() && !(sessionRef.current.dekKey && sessionRef.current.keys && vaultRef.current)) return { ok: false };
    const uid = userIdRef.current || userRef.current?.id;
    const dek = sessionRef.current.dekKey;
    if (!uid || !dek || !vaultRef.current) return { ok: false };
    if (!sessionRef.current.keys) return { ok: false };
    // Only an in-flight save with no pending edits: leave existing cache untouched.
    if (!dirtyRef.current && inFlightRef.current) return { ok: true, skipped: true };
    if (!dirtyRef.current && !pendingSnapshotRef.current) return { ok: true, skipped: true };
    const version = baseVersionRef.current + 1;
    try {
      const snap = await encryptVault(vaultRef.current, dek, vaultAad(uid, version));
      const out = { version, nonce: snap.nonce, ciphertext: snap.ciphertext };
      if (snap.ciphertext.length <= MAX_CIPHERTEXT_CHARS) {
        pendingSnapshotRef.current = { ...out, editSeq: editSeqRef.current, baseVersion: baseVersionRef.current };
      } else {
        pendingSnapshotRef.current = { ...out, editSeq: editSeqRef.current, overLimit: true, baseVersion: baseVersionRef.current };
      }
      const keepSent = lastSentRef.current;
      // Keep prior lastSent unchanged; write pending cache.
      const doc = currentCacheDoc({
        pending: true,
        baseVersion: baseVersionRef.current,
        version,
        nonce: snap.nonce,
        ciphertext: snap.ciphertext,
        lastSent: keepSent,
      });
      const written = writeCacheDoc(doc);
      if (written.ok) { dirtyRef.current = true; unsentRef.current = false; }
      return { ok: true, written: written.ok };
    } catch (e) {
      if (String(e?.message || '').includes('plaintext exceeds')) {
        setUiNotice('Vault too large');
        return { ok: false, overLimit: true };
      }
      return { ok: false, error: e?.message || 'Encryption failed' };
    }
  }, [currentCacheDoc, writeCacheDoc, setUiNotice]);

  // ─── Boot / auth state machine ───────────────────────────────────────────

  const readCachedProfilePrefs = (cache) => normalizeProfilePrefs(cache?.profile || {});

  const updateClientProfile = (prefs) => {
    clientProfileRef.current = normalizeProfilePrefs(prefs);
  };

  const applyServerOrCacheProfile = useCallback((cache, serverPrefs) => {
    let chosen;
    if (cache && cache.status === 'ok' && cache.cache.profileDirty) {
      chosen = normalizeProfilePrefs(cache.cache.profile);
      profileDirtyRef.current = true;
    } else if (serverPrefs) {
      chosen = normalizeProfilePrefs(serverPrefs);
      profileDirtyRef.current = false;
    } else if (cache && cache.status === 'ok') {
      chosen = normalizeProfilePrefs(cache.cache.profile);
      profileDirtyRef.current = !!cache.cache.profileDirty;
    } else {
      chosen = { dark_mode: false, display_currency: 'EUR' };
      profileDirtyRef.current = false;
    }
    clientProfileRef.current = chosen;
    profilePrefsRef.current = chosen;
    applyProfilePrefs(chosen);
  }, [applyProfilePrefs]);

  const finishUnlocked = useCallback((args) => {
    const {
      uid, vault, keysRow, baseVersion, base, cacheClean, profileDirty = false, serverPrefs = null, cache = null, seedUiPrefs = null,
    } = args;
    accountModeRef.current = 'secret';
    setAccountMode('secret');
    const fr = forceResetRef.current;
    if (fr && fr.pending) {
      fr.pendingArgs = args;
      setForceResetPending({
        dek: sessionRef.current.dekKey,
        keysRow: validateVaultKeysRow(keysRow, uid).ok ? validateVaultKeysRow(keysRow, uid).keys : keysRow,
        args,
      });
      changePhase('unlock');
      return;
    }
    sessionRef.current = { dekKey: sessionRef.current.dekKey, keys: keysRow };
    const verified = validateVaultKeysRow(keysRow, uid);
    if (verified.ok) sessionRef.current.keys = verified.keys;
    ownedLocalKeysRef.current = Array.isArray(cache?.ownedLocalKeys) ? [...cache.ownedLocalKeys] : ownedLocalKeysRef.current;
    const cacheInfo = cache ? (cache.status ? cache : { status: 'ok', cache }) : null;
    applyServerOrCacheProfile(cacheInfo, serverPrefs);
    if (profileDirty) profileDirtyRef.current = true;
    baseVersionRef.current = baseVersion;
    baseRef.current = base;
    lastSentRef.current = null;
    pendingSnapshotRef.current = null;
    cleanSnapshotRef.current = cacheClean ? { version: base.version, nonce: base.nonce, ciphertext: cacheClean.ciphertext || '' } : null;
    dirtyRef.current = false;
    unsentRef.current = false;
    inFlightRef.current = false;
    inFlightPromiseRef.current = null;
    backoffMsRef.current = 5000;
    lastAttemptRef.current = 0;
    const vps = vault.portfolios;
    const prefs = seedUiPrefs || readUiPrefs(uid);
    const ids = new Set(vps.map((p) => p.id));
    let checked = (prefs.checkedPortfolioIds || []).filter((id) => ids.has(id));
    if (checked.length === 0 && vps[0]) checked = [vps[0].id];
    let active = prefs.activePortfolioId;
    if (!active || !checked.includes(active)) active = checked[0] || null;
    uiPrefsRef.current = { viewStates: prefs.viewStates, activePortfolioId: active, checkedPortfolioIds: checked };
    applyViewStates(prefs.viewStates);
    vaultRef.current = vault;
    hydrateFromVaultDoc(vault, checked, active);
    writeUiPrefs(uid, uiPrefsRef.current);
    hydratingUserRef.current = uid;
    isHydratingRef.current = false;
    if (cacheClean && cacheStatusRef.current !== 'damaged' && sessionRef.current.keys) {
      const doc = {
        keys: sessionRef.current.keys,
        profile: { dark_mode: !!profilePrefsRef.current.dark_mode, display_currency: profilePrefsRef.current.display_currency === 'USD' ? 'USD' : 'EUR' },
        profileDirty: !!profileDirtyRef.current,
        pending: false,
        baseVersion,
        version: baseVersion,
        nonce: base.nonce,
        ciphertext: cacheClean.ciphertext,
        base,
        lastSent: null,
        ownedLocalKeys: Array.isArray(ownedLocalKeysRef.current) ? [...ownedLocalKeysRef.current] : [],
      };
      const wr = writeVaultCache(uid, doc);
      if (wr.ok) { cacheStatusRef.current = 'ok'; cacheRef.current = doc; lastCacheSigRef.current = JSON.stringify([doc.baseVersion, doc.version, doc.nonce, doc.ciphertext, doc.base, doc.lastSent, doc.pending]); }
    }
    changePhase('unlocked');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) setOfflineFlag(true); else setOfflineFlag(false);
    setOverLimitState(null);
    setOverlayState(null);
  }, [applyServerOrCacheProfile, applyViewStates, changePhase, hydrateFromVaultDoc, setOfflineFlag, setOverlayState, writeUiPrefs]);

  const finishRegularUnlocked = useCallback(({ uid, vault, profile, seedUiPrefs = null }) => {
    accountModeRef.current = 'regular';
    setAccountMode('regular');
    sessionRef.current = { dekKey: null, keys: null };
    ownedLocalKeysRef.current = [];
    baseVersionRef.current = 0;
    baseRef.current = null;
    lastSentRef.current = null;
    pendingSnapshotRef.current = null;
    cleanSnapshotRef.current = null;
    dirtyRef.current = false;
    unsentRef.current = false;
    inFlightRef.current = false;
    inFlightPromiseRef.current = null;
    editSeqRef.current = 0;
    backoffMsRef.current = 5000;
    lastAttemptRef.current = 0;
    overlayRef.current = null;
    const prefsProfile = normalizeProfilePrefs(profile || {});
    profilePrefsRef.current = prefsProfile;
    profileDirtyRef.current = false;
    clientProfileRef.current = prefsProfile;
    applyProfilePrefs(prefsProfile);
    const vps = vault.portfolios;
    const prefs = seedUiPrefs || readUiPrefs(uid);
    const ids = new Set(vps.map((p) => p.id));
    let checked = (prefs.checkedPortfolioIds || []).filter((id) => ids.has(id));
    if (checked.length === 0 && vps[0]) checked = [vps[0].id];
    let active = prefs.activePortfolioId;
    if (!active || !checked.includes(active)) active = checked[0] || null;
    uiPrefsRef.current = { viewStates: prefs.viewStates, activePortfolioId: active, checkedPortfolioIds: checked };
    applyViewStates(prefs.viewStates);
    vaultRef.current = vault;
    hydrateFromVaultDoc(vault, checked, active);
    writeUiPrefs(uid, uiPrefsRef.current);
    hydratingUserRef.current = uid;
    isHydratingRef.current = false;
    changePhase('unlocked');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) setOfflineFlag(true); else setOfflineFlag(false);
    setOverLimitState(null);
    setOverlayState(null);
  }, [applyProfilePrefs, applyViewStates, changePhase, hydrateFromVaultDoc, setOfflineFlag, setOverlayState, writeUiPrefs]);

  const openRegularAccount = useCallback(async (uid, profile, { runId = null, seedViewStates = null } = {}) => {
    accountModeRef.current = 'regular';
    setAccountMode('regular');
    setCacheStatusAndRef('absent', null);
    setCacheDamagedNotice(false);
    const ensured = await ensureDefaultRegularPortfolio(supabase, uid);
    if (runId !== null && runId !== bootRunRef.current) return false;
    if (!ensured.ok) {
      setBootError({ type: ensured.offline ? 'unreachable' : 'error', message: ensured.error || 'Could not load account data' });
      changePhase('unlock');
      return false;
    }
    const lv = await loadLegacyVault(supabase, uid);
    if (runId !== null && runId !== bootRunRef.current) return false;
    if (!lv.ok) {
      setBootError({ type: lv.offline ? 'unreachable' : 'error', message: lv.error || 'Could not load account data' });
      changePhase('unlock');
      return false;
    }
    const mapped = mapLegacyToVault(lv.snapshot, { now: new Date().toISOString(), idMap: {} });
    if (!mapped.ok) {
      setBootError({ type: 'error', message: mapped.error || 'Could not load account data' });
      changePhase('unlock');
      return false;
    }
    if (mapped.dropped && mapped.dropped.length > 0) {
      const n = mapped.dropped.length;
      setUiNotice(`${n} invalid portfolio row${n === 1 ? '' : 's'} could not be loaded and will be removed on the next save.`);
    }
    let seed = null;
    if (seedViewStates && !hasStoredUiPrefs(uid)) seed = migrationUiPrefs(seedViewStates, mapped.vault);
    clearVaultCache(uid);
    finishRegularUnlocked({ uid, vault: mapped.vault, profile, seedUiPrefs: seed });
    return true;
  }, [changePhase, finishRegularUnlocked]);

  const checkLeftovers = useCallback(async (uid) => {
    if (accountModeRef.current === 'regular') return;
    if (!supabase || !uid) return;
    try {
      const bs = await checkBootState(supabase, uid);
      if (!bs.ok) return;
      if (!bs.hasLegacyPortfolios && !(bs.legacyApiKeyCount > 0) && !bs.viewStatesNonEmpty) { setLeftoverInfo(null); return; }
      if (!bs.hasLegacyPortfolios && (bs.legacyApiKeyCount > 0 || bs.viewStatesNonEmpty)) {
        const res = await cleanupStaleProfile(supabase, uid);
        if (!res.ok) setLeftoverInfo({ kind: 'stale-error', res });
        else setLeftoverInfo(null);
        return;
      }
      setLeftoverInfo({ kind: 'loading' });
      const counted = await countLegacyRows(supabase, uid);
      if (!counted.ok) { setLeftoverInfo({ kind: 'error', error: counted.error }); return; }
      const lc = counted.legacyRowCounts;
      const N = (lc.portfolios || 0) + (lc.assets || 0) + (lc.transactions || 0);
      if (N > 0) setLeftoverInfo({ kind: 'leftover', N, stale: (bs.legacyApiKeyCount > 0 || bs.viewStatesNonEmpty) });
      else if (bs.legacyApiKeyCount > 0 || bs.viewStatesNonEmpty) {
        const res = await cleanupStaleProfile(supabase, uid);
        if (!res.ok) setLeftoverInfo({ kind: 'stale-error', res });
        else setLeftoverInfo(null);
      } else setLeftoverInfo(null);
    } catch { /* ignore */ }
  }, []);

  const resetForUserChange = useCallback(() => {
    bootRunRef.current += 1;
    resetSensitiveState();
    setLeftoverInfo(null);
    profileDirtyRef.current = false;
    ownedLocalKeysRef.current = [];
    clientProfileRef.current = { dark_mode: false, display_currency: 'EUR' };
  }, [resetSensitiveState]);

  const enterGuest = useCallback(({ involuntary, keepExistingUser = false } = {}) => {
    if (keepExistingUser && userRef.current) {
      // lock path keeps signed-in user
    } else {
      userRef.current = null;
      setUser(null);
      userIdRef.current = null;
    }
    changePhase('checking');
    prepareUser('guest');
    changePhase('guest');
    setOverlayState(null);
  }, [changePhase, prepareUser, setOverlayState]);

  const bootUser = useCallback(async (u, { offlineFallback = false, blockedFallback = false } = {}) => {
    const uid = u.id;
    const runId = ++bootRunRef.current;
    userIdRef.current = uid;
    userRef.current = u;
    resetSensitiveStateKeepUser(setUser, u);
    profileDirtyRef.current = false;
    ownedLocalKeysRef.current = [];
    updateClientProfile({ dark_mode: false, display_currency: 'EUR' });
    prepareUser('signed-in');
    changePhase('checking');
    setOverlayState(null);
    setBootError(null);
    setLeftoverInfo(null);

    const cacheRes = readVaultCache(uid);
    setCacheStatusAndRef(cacheRes.status, cacheRes.status === 'ok' ? cacheRes.cache : null);
    if (cacheRes.status === 'damaged') setCacheDamagedNotice(true);
    if (blockedFallback) {
      authFallbackBlockedRef.current = true;
      setOfflineMode(false);
      setOfflineFlag(false);
      setBootError({ type: 'unreachable' });
      changePhase('unlock');
      return;
    }
    authFallbackBlockedRef.current = false;
    if (offlineFallback || offlineRef.current || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      setOfflineMode(true);
      setOfflineFlag(true);
      if (cacheRes.status === 'ok') {
        if (!hasCryptoSupport()) { setBootError({ type: 'unsupported' }); changePhase('unlock'); return; }
        updateClientProfile(cacheRes.cache.profile);
        applyProfilePrefs(normalizeProfilePrefs(cacheRes.cache.profile));
        setBootState({ vaultKeysRow: cacheRes.cache.keys, vaultsRowExists: true, offline: true });
        changePhase('unlock');
        return;
      }
      if (cacheRes.status === 'damaged') {
        setBootError({ type: 'cache-damaged' });
        changePhase('unlock');
        return;
      }
      setBootError({ type: 'unreachable' });
      changePhase('unlock');
      return;
    }
    const profRes = await ensureProfileRow(supabase, uid);
    if (runId !== bootRunRef.current) return;
    if (!profRes.ok) {
      if (profRes.offline) {
        setOfflineMode(true); setOfflineFlag(true);
        if (cacheRes.status === 'ok') {
          if (!hasCryptoSupport()) { setBootError({ type: 'unsupported' }); changePhase('unlock'); return; }
          updateClientProfile(cacheRes.cache.profile);
          applyProfilePrefs(normalizeProfilePrefs(cacheRes.cache.profile));
          setBootState({ vaultKeysRow: cacheRes.cache.keys, vaultsRowExists: true, offline: true });
          changePhase('unlock');
          return;
        }
        if (cacheRes.status === 'damaged') { setBootError({ type: 'cache-damaged' }); changePhase('unlock'); return; }
        setBootError({ type: 'unreachable' });
        changePhase('unlock');
        return;
      }
      setBootError({ type: 'error', message: profRes.error || 'Could not load account' });
      changePhase('unlock');
      return;
    }
    updateClientProfile(profRes.profile);
    setOfflineMode(false); setOfflineFlag(false);
    const bs = await checkBootState(supabase, uid);
    if (runId !== bootRunRef.current) return;
    if (!bs.ok) {
      if (bs.offline) {
        setOfflineMode(true); setOfflineFlag(true);
        if (cacheRes.status === 'ok') {
          if (!hasCryptoSupport()) { setBootError({ type: 'unsupported' }); changePhase('unlock'); return; }
          applyProfilePrefs(normalizeProfilePrefs(cacheRes.cache.profile));
          setBootState({ vaultKeysRow: cacheRes.cache.keys, vaultsRowExists: true, offline: true });
          changePhase('unlock');
          return;
        }
        if (cacheRes.status === 'damaged') { setBootError({ type: 'cache-damaged' }); changePhase('unlock'); return; }
        setBootError({ type: 'unreachable' });
        changePhase('unlock');
        return;
      }
      setBootError({ type: 'error', message: bs.error || 'Could not load vault state' });
      changePhase('unlock');
      return;
    }
    setBootState(bs);
    if (!bs.vaultKeysRow && !bs.vaultsRowExists && bs.regularModeMarked) {
      updateClientProfile(profRes.profile);
      await openRegularAccount(uid, profRes.profile, { runId, seedViewStates: bs.viewStates });
      return;
    }
    if (bs.vaultKeysRow || bs.vaultsRowExists) {
      if (!hasCryptoSupport()) {
        if (cacheRes.status === 'ok') updateClientProfile(cacheRes.cache.profile);
        setBootError({ type: 'unsupported' });
        changePhase('unlock');
        return;
      }
    }
    if (bs.vaultKeysRow) {
      const validated = validateVaultKeysRow(bs.vaultKeysRow, uid);
      if (!validated.ok) {
        setBootError({ type: 'vault-unavailable', message: validated.error });
        if (cacheRes.status === 'ok') {
          updateClientProfile(cacheRes.cache.profile);
        }
        changePhase('unlock');
        return;
      }
      if (bs.vaultsRowExists) {
        if (cacheRes.status === 'ok' && cacheRes.cache.profileDirty) applyProfilePrefs(normalizeProfilePrefs(cacheRes.cache.profile));
        else applyProfilePrefs(profRes.profile);
        changePhase('unlock');
      } else {
        if (cacheRes.status === 'ok') applyProfilePrefs(normalizeProfilePrefs(cacheRes.cache.profile));
        else applyProfilePrefs(profRes.profile);
        changePhase('incomplete-setup');
      }
      return;
    }
    if (bs.vaultsRowExists) {
      changePhase('vault-without-keys');
      return;
    }
    updateClientProfile(profRes.profile);
    setAccountChoiceError(null);
    changePhase('account-mode');
  }, [applyProfilePrefs, changePhase, openRegularAccount, prepareUser, resetSensitiveState, setOfflineFlag, setOverlayState]);

  // helper that mirrors resetSensitiveState but preserves the signed-in user object
  function resetSensitiveStateKeepUser(_setU, u) {
    resetSensitiveState({ keepUser: true });
    userRef.current = u;
    setUser(u);
  }

  // Boot effect keyed on user id
  useEffect(() => {
    if (!authReady) return;
    const uid = user?.id || null;
    if (bootedUserRef.current === uid) return;
    bootedUserRef.current = uid;
    if (user) {
      const opts = pendingBootOptsRef.current && pendingBootOptsRef.current.uid === user.id
        ? pendingBootOptsRef.current
        : {};
      pendingBootOptsRef.current = null;
      bootUser(user, opts);
    } else {
      pendingBootOptsRef.current = null;
      resetForUserChange();
      enterGuest();
    }
  }, [authReady, user?.id, bootUser, enterGuest, resetForUserChange]);

  // Initial auth resolution (not relying on onAuthStateChange alone)
  useEffect(() => {
    let cancelled = false;
    const markReady = () => {
      if (cancelled) return;
      authReadyRef.current = true;
      setAuthReady(true);
    };
    if (!supabase) {
      bootedUserRef.current = '__none__';
      markReady();
      return () => { cancelled = true; };
    }
    const readFallback = () => {
      let raw = null;
      try { const k = authTokenKey(); if (k) raw = localStorage.getItem(k); } catch { /* ignore */ }
      if (raw == null) return { raw: null, uid: null, email: null };
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { parsed = null; }
      const uidRaw = parsed?.user?.id || parsed?.user_id || null;
      const uid = typeof uidRaw === 'string' && uidRaw ? uidRaw : null;
      return { raw, uid, email: parsed?.user?.email || null };
    };
    const findCacheOwner = (requireOk = false) => {
      const uids = [];
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          const m = /^investo-vault-(.+)$/.exec(k || '');
          if (m && m[1]) uids.push(m[1]);
        }
      } catch { return null; }
      for (const uid of uids) {
        const r = readVaultCache(uid);
        if (r.status === 'ok') return uid;
        if (!requireOk && r.status === 'damaged') return uid;
      }
      return requireOk ? null : (uids[0] || null);
    };
    const setResolvedUser = (u, opts = {}) => {
      if (cancelled) return;
      const offlineFallback = !!opts.offlineFallback;
      const blockedFallback = !!opts.blockedFallback;
      const curId = userRef.current?.id || null;
      if (curId && curId === u.id) {
        userRef.current = u;
        setUser(u);
        bootedUserRef.current = u.id;
        bootUser(u, { offlineFallback, blockedFallback });
        return;
      }
      pendingBootOptsRef.current = { uid: u.id, offlineFallback, blockedFallback };
      setUser(u);
    };
    const resolve = async () => {
      if (cancelled) return;
      let rawBefore = null;
      try { const k = authTokenKey(); if (k) rawBefore = localStorage.getItem(k); } catch { /* ignore */ }
      let session = null;
      let sessError = null;
      try {
        const res = await raceWithTimeout(supabase.auth.getSession(), 8000);
        session = res?.data?.session || null;
        sessError = res?.error || null;
      } catch (e) { sessError = e; }
      if (cancelled) return;
      if (session?.user && typeof session.user.id === 'string' && session.user.id) {
        setResolvedUser(normalizeUser(session.user), {});
        markReady();
        return;
      }
      if (sessError && isRetryableAuthError(sessError)) {
        const fb = readFallback();
        if (fb.raw != null && fb.uid) {
          setResolvedUser(normalizeUser({ id: fb.uid, email: fb.email }), { offlineFallback: true });
          markReady();
          return;
        }
        if (fb.raw != null && !fb.uid) {
          // Unparseable fallback without a definitive sign-out: never unlock; with a cache show unreachable.
          const cacheUid = findCacheOwner();
          if (cacheUid) {
            setResolvedUser(normalizeUser({ id: cacheUid }), { blockedFallback: true });
            markReady();
            return;
          }
          setUser(null);
          markReady();
          return;
        }
        // Retryable auth failure with no stored fallback: offline-unlock a valid cache owner;
        // otherwise show unreachable/Retry (never guest).
        const cacheUid = findCacheOwner(true);
        if (cacheUid) {
          setResolvedUser(normalizeUser({ id: cacheUid }), { offlineFallback: true });
          markReady();
          return;
        }
        authFallbackBlockedRef.current = true;
        setOfflineMode(false);
        setOfflineFlag(false);
        setBootError({ type: 'unreachable' });
        changePhase('unlock');
        return;
      }
      // Definitive invalid session, malformed stored session, or no session -> guest.
      setUser(null);
      markReady();
    };
    resolveAuthRef.current = resolve;
    resolve();
    return () => { cancelled = true; if (resolveAuthRef.current === resolve) resolveAuthRef.current = null; };
  }, [bootUser, enterGuest, changePhase, setOfflineFlag]);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signInWithOAuth({ provider: 'google' });
  }, []);

  // Auth state listener — synchronous callback
  useEffect(() => {
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        const uid = session?.user?.id || null;
        if (!uid || uid === (userRef.current?.id || null)) return;
      }
      if (event === 'SIGNED_OUT') {
        if (voluntarySignOutRef.current) return;
        setUser(null);
        return;
      }
      if (session?.user) {
        const u = normalizeUser(session.user);
        if (userRef.current?.id === u.id) return;
        setUser(u);
      } else if (event === 'INITIAL_SESSION') {
        // Initial resolution handled by getSession effect.
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  // ─── Unlock / reconciliation ─────────────────────────────────────────────

  const keysWrapEqual = (a, b) => !!a && !!b &&
    a.kdf === b.kdf && a.iterations === b.iterations && a.salt === b.salt &&
    a.wrapped_dek === b.wrapped_dek && a.wrapped_nonce === b.wrapped_nonce &&
    a.key_version === b.key_version;

  const refreshCacheKeys = useCallback((keys) => {
    sessionRef.current.keys = keys;
    if (cacheStatusRef.current === 'ok' && cacheRef.current) {
      const doc = { ...cacheRef.current, keys };
      if (writeVaultCache(userIdRef.current, doc).ok) cacheRef.current = doc;
    }
  }, []);

  const adoptServerVault = useCallback(async ({
    uid, serverRow, keysRow, serverPrefs, cache, cacheProfileDirty, hydrate = true, cleanCache = true,
  }) => {
    let decrypted;
    try {
      decrypted = await decryptVault(serverRow.nonce, serverRow.ciphertext, sessionRef.current.dekKey, vaultAad(uid, serverRow.version));
    } catch (e) {
      setBootError({ type: 'format-corrupted', message: e?.message || 'Could not decrypt vault' });
      return false;
    }
    const validated = validateVault(decrypted);
    if (!validated.ok) {
      setBootError({ type: 'format-corrupted', message: validated.error });
      return false;
    }
    if (JSON.stringify(decrypted) !== JSON.stringify(validated.vault)) setUiNotice('Vault details normalized');
    const serverRef = { version: serverRow.version, nonce: serverRow.nonce, sha256: await sha256Hex(serverRow.ciphertext) };
    const cleanSnap = { version: serverRow.version, nonce: serverRow.nonce, ciphertext: serverRow.ciphertext };
    if (cleanCache) {
      const baseProfile = cacheProfileDirty && cache ? cache.profile : (serverPrefs || { dark_mode: false, display_currency: 'EUR' });
      const doc = {
        keys: keysRow,
        profile: normalizeProfilePrefs(baseProfile),
        profileDirty: !!cacheProfileDirty,
        pending: false,
        baseVersion: serverRow.version,
        version: serverRow.version,
        nonce: serverRow.nonce,
        ciphertext: serverRow.ciphertext,
        base: serverRef,
        lastSent: null,
        ownedLocalKeys: Array.isArray(cache?.ownedLocalKeys) ? [...cache.ownedLocalKeys] : [],
      };
      if (cacheStatusRef.current !== 'damaged') {
        const wr = writeCacheDoc(doc);
        if (wr.ok) {
          cleanSnapshotRef.current = cleanSnap;
        }
      }
    }
    finishUnlocked({
      uid, vault: validated.vault, keysRow, baseVersion: serverRow.version, base: serverRef,
      cacheClean: cleanSnap, profileDirty: !!cacheProfileDirty, serverPrefs,
      cache: cache ? { ...cache, ownedLocalKeys: cache.ownedLocalKeys || [] } : null,
    });
    checkLeftovers(uid);
    return true;
  }, [checkLeftovers, finishUnlocked, setUiNotice, writeCacheDoc]);

  const handleUnlockSubmit = useCallback(async () => {
    if (unlockBusy) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid) return;
    setUnlockBusy(true);
    setUnlockError(null);
    const epoch = epochRef.current;
    const cacheRes = readVaultCache(uid);
    const cache = cacheRes.status === 'ok' ? cacheRes.cache : null;
    setCacheStatusAndRef(cacheRes.status, cache);
    const credIsRecovery = unlockMode === 'recovery';
    const cred = credIsRecovery ? unlockRecovery : unlockPassphrase;
    const cachedOffline = offlineMode || offlineRef.current;

    const deriveAndUnwrap = async (keysRow) => {
      if (credIsRecovery) {
        const kek = await deriveKek(normalizeRecoveryCode(cred), keysRow.recovery_salt, keysRow.iterations, keysRow.key_version);
        const raw = await unwrapDek(keysRow.recovery_wrapped_dek, keysRow.recovery_nonce, kek, recoveryAad(uid, keysRow.key_version));
        try { return await importDekKey(raw); } finally { raw.fill(0); }
      }
      const kek = await deriveKek(cred, keysRow.salt, keysRow.iterations, keysRow.key_version);
      const raw = await unwrapDek(keysRow.wrapped_dek, keysRow.wrapped_nonce, kek, dekAad(uid, keysRow.key_version));
      try { return await importDekKey(raw); } finally { raw.fill(0); }
    };

    const tryCachedOfflineUnlock = async () => {
      if (cacheRes.status === 'damaged') {
        setBootError({ type: 'cache-damaged' });
        setUnlockBusy(false);
        return;
      }
      if (!cache) { setBootError({ type: 'unreachable' }); setUnlockBusy(false); return; }
      if (credIsRecovery) {
        setBootError({ type: 'unreachable' });
        setUnlockBusy(false);
        return;
      }
      const keysVal = validateVaultKeysRow(cache.keys, uid);
      if (!keysVal.ok) { setBootError({ type: 'cache-damaged' }); setUnlockBusy(false); return; }
      let dek = null;
      try {
        dek = await deriveAndUnwrap(keysVal.keys);
      } catch (e) {
        sessionRef.current = { dekKey: null, keys: null };
        setUnlockError('Wrong passphrase or damaged key data');
        setUnlockBusy(false);
        return;
      }
      try {
        if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
        const dec = await decryptVault(cache.nonce, cache.ciphertext, dek, vaultAad(uid, cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        const val = validateVault(dec);
        if (!val.ok) throw new Error(val.error || 'Invalid cached vault');
        if (JSON.stringify(dec) !== JSON.stringify(val.vault)) setUiNotice('Vault details normalized');
        updateClientProfile(cache.profile);
        const clean = { version: cache.version, nonce: cache.nonce, ciphertext: cache.ciphertext };
        const baseArg = cache.base || null;
        sessionRef.current = { dekKey: dek, keys: keysVal.keys };
        finishUnlocked({
          uid, vault: val.vault, keysRow: keysVal.keys, baseVersion: cache.baseVersion,
          base: baseArg,
          cacheClean: cache.pending ? null : clean,
          profileDirty: !!cache.profileDirty,
          serverPrefs: normalizeProfilePrefs(cache.profile), cache,
        });
        if (cache.pending) {
          pendingSnapshotRef.current = { version: cache.version, nonce: cache.nonce, ciphertext: cache.ciphertext, editSeq: editSeqRef.current, baseVersion: cache.baseVersion };
          dirtyRef.current = true;
          lastSentRef.current = cache.lastSent || null;
          unsentRef.current = false;
        }
        setOfflineFlag(true);
        setOfflineMode(true);
        setUnlockBusy(false);
      } catch (e) {
        sessionRef.current = { dekKey: null, keys: null };
        setUnlockError('Cached copy is damaged');
        setUnlockBusy(false);
      }
    };

    if (cachedOffline) {
      await tryCachedOfflineUnlock();
      return;
    }

    // Online unlock: always re-fetch + validate current vault_keys row
    const freshKeys = await fetchVaultKeys(supabase, uid);
    if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
    if (!freshKeys.ok) {
      if (freshKeys.offline) {
        if (credIsRecovery) { setBootError({ type: 'unreachable' }); setUnlockBusy(false); return; }
        await tryCachedOfflineUnlock();
        return;
      }
      setBootError({ type: freshKeys.offline ? 'unreachable' : 'error', message: freshKeys.error || 'Could not load vault keys' });
      setUnlockBusy(false);
      return;
    }
    if (!freshKeys.row) {
      setBootError({ type: 'missing-keys' });
      setUnlockBusy(false);
      return;
    }
    const keysVal = validateVaultKeysRow(freshKeys.row, uid);
    if (!keysVal.ok) {
      setBootError({ type: 'vault-unavailable', message: keysVal.error });
      setUnlockBusy(false);
      return;
    }
    if (credIsRecovery) {
      try { normalizeRecoveryCode(cred); } catch { setUnlockError('Wrong recovery code or damaged key data'); setUnlockBusy(false); return; }
    }
    let dek;
    try {
      dek = await deriveAndUnwrap(keysVal.keys);
    } catch (e) {
      if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
      let again = null;
      try { again = await fetchVaultKeys(supabase, uid); } catch { again = null; }
      if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
      if (again && !again.ok && again.offline) {
        setBootError({ type: 'unreachable', message: again.error || 'Could not reach sync service' });
        setUnlockBusy(false);
        return;
      }
      if (again && again.ok && !again.row) {
        setBootError({ type: 'missing-keys' });
        setUnlockBusy(false);
        return;
      }
      if (again && again.ok && again.row) {
        const av = validateVaultKeysRow(again.row, uid);
        if (!av.ok) { setBootError({ type: 'vault-unavailable', message: av.error }); setUnlockBusy(false); return; }
        if (!keysWrapEqual(av.keys, keysVal.keys)) {
          setUnlockError(credIsRecovery ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data');
          setUnlockBusy(false);
          return;
        }
      }
      if (again && !again.ok) { setBootError({ type: 'error', message: again.error || 'Could not load vault keys' }); setUnlockBusy(false); return; }
      setBootError({ type: 'unlock-failed', message: credIsRecovery ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data', credIsRecovery });
      setUnlockBusy(false);
      return;
    }
    if (epoch !== epochRef.current) { setUnlockBusy(false); return; }

    const vres = await fetchVault(supabase, uid);
    if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
    if (!vres.ok) {
      if (credIsRecovery) {
        setBootError({ type: vres.offline ? 'unreachable' : 'error', message: vres.error || (vres.offline ? 'Could not reach sync service' : 'Could not load vault') });
        setUnlockBusy(false);
        return;
      }
      if (vres.offline) { await tryCachedOfflineUnlock(); return; }
      setBootError({ type: 'error', message: vres.error || 'Could not load vault' });
      setUnlockBusy(false);
      return;
    }

    // Wrap-mismatch cache keys: try cache decrypt with current DEK
    let cacheUsable = cache;
    let cacheWrapMismatch = false;
    let cacheDecrypted = false;
    if (cache && !keysWrapEqual(cache.keys, keysVal.keys)) {
      cacheWrapMismatch = true;
      try {
        await decryptVault(cache.nonce, cache.ciphertext, dek, vaultAad(uid, cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        cacheUsable = { ...cache, keys: keysVal.keys };
        cacheDecrypted = true;
      } catch {
        cacheUsable = cache.pending ? cache : null;
      }
    }

    if (!vres.row) {
      if (credIsRecovery) {
        // Recovery unlock with no server vault: no key write until a vault exists.
        if (!cache || cacheRes.status !== 'ok') {
          setBootError({ type: 'vault-missing' });
          setUnlockBusy(false);
          return;
        }
        let cachedVault = null;
        try {
          const dec = await decryptVault(cache.nonce, cache.ciphertext, dek, vaultAad(uid, cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
          const val = validateVault(dec);
          if (val.ok) cachedVault = val.vault;
        } catch { cachedVault = null; }
        if (!cachedVault) {
          const ckv = validateVaultKeysRow(cache.keys, uid);
          if (ckv.ok) setCacheDamagedNotice(true);
          setBootError({ type: 'vault-missing', damagedCache: ckv.ok });
          setUnlockBusy(false);
          return;
        }
        const baseV = Number.isInteger(cache.baseVersion) ? cache.baseVersion : Math.max(0, (cache.version || 1) - 1);
        const version = baseV + 1;
        let snap;
        try {
          snap = await encryptVault(cachedVault, dek, vaultAad(uid, version));
        } catch (e) {
          if (String(e?.message || '').includes('plaintext exceeds')) setBootError({ type: 'error', message: 'Vault too large' });
          else setBootError({ type: 'error', message: e?.message || 'Could not encrypt vault' });
          setUnlockBusy(false);
          return;
        }
        if (snap.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
          setBootError({ type: 'error', message: 'Vault too large' });
          setUnlockBusy(false);
          return;
        }
        const newRef = { version, nonce: snap.nonce, sha256: await sha256Hex(snap.ciphertext) };
        const prior = [];
        const pushPrior = (r) => {
          if (r && r.version && r.nonce && r.sha256 && !refsEqualRef(r, newRef) && !prior.some((x) => refsEqualRef(x, r))) prior.push(r);
        };
        pushPrior(cache.lastSent);
        pushPrior(cache.base);
        const snapshot = { version, nonce: snap.nonce, ciphertext: snap.ciphertext };
        const sessionCtx = { dekKey: dek, keys: keysVal.keys };
        const insertRes = await insertVaultSnapshot(supabase, uid, baseV, snapshot, prior, sessionCtx);
        if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
        if (insertRes.status !== 'saved') {
          if (insertRes.status === 'conflict') setBootError({ type: 'error', message: 'Vault changed on another device. Retry.' });
          else if (insertRes.offline) setBootError({ type: 'unreachable', message: insertRes.error || 'Could not reach sync service' });
          else setBootError({ type: 'error', message: insertRes.error || 'Could not recreate vault' });
          setUnlockBusy(false);
          return;
        }
        const clean = { version, nonce: snapshot.nonce, ciphertext: snapshot.ciphertext };
        const profile = normalizeProfilePrefs(clientProfileRef.current || cache.profile);
        const cacheDoc = {
          keys: keysVal.keys,
          profile,
          profileDirty: false,
          pending: false,
          baseVersion: version,
          version,
          nonce: snapshot.nonce,
          ciphertext: snapshot.ciphertext,
          base: newRef,
          lastSent: null,
          ownedLocalKeys: Array.isArray(cache.ownedLocalKeys) ? [...cache.ownedLocalKeys] : [],
        };
        const wres = writeVaultCache(uid, cacheDoc);
        if (wres.ok) { cacheStatusRef.current = 'ok'; cacheRef.current = cacheDoc; }
        sessionRef.current = { dekKey: dek, keys: keysVal.keys };
        forceResetRef.current = { pending: true, pendingArgs: null, keysRow: keysVal.keys, uid };
        finishUnlocked({
          uid, vault: cachedVault, keysRow: keysVal.keys, baseVersion: version, base: newRef,
          cacheClean: clean, profileDirty: false, serverPrefs: profile, cache: cacheDoc,
        });
        setUnlockBusy(false);
        return;
      }
      // passphrase unlock, missing cloud vault
      if (cacheUsable) {
        let decrypted = null;
        try {
          decrypted = await decryptVault(cacheUsable.nonce, cacheUsable.ciphertext, dek, vaultAad(uid, cacheUsable.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        } catch { decrypted = null; }
        if (decrypted) {
          const val = validateVault(decrypted);
          if (val.ok) {
            sessionRef.current = { dekKey: dek, keys: keysVal.keys };
            const cleanSnap = { version: cacheUsable.version, nonce: cacheUsable.nonce, ciphertext: cacheUsable.ciphertext };
            finishUnlocked({
              uid, vault: val.vault, keysRow: keysVal.keys, baseVersion: cacheUsable.baseVersion, base: cacheUsable.base,
              cacheClean: cacheUsable.pending ? null : cleanSnap,
              profileDirty: !!cacheUsable.profileDirty, serverPrefs: normalizeProfilePrefs(cacheUsable.profile), cache: cacheUsable,
            });
            if (cacheUsable.pending) {
              pendingSnapshotRef.current = { version: cacheUsable.version, nonce: cacheUsable.nonce, ciphertext: cacheUsable.ciphertext, editSeq: editSeqRef.current, baseVersion: cacheUsable.baseVersion };
              lastSentRef.current = cacheUsable.lastSent || null;
              dirtyRef.current = true;
            }
            setOverlayState({ type: 'missing' });
            setUnlockBusy(false);
            return;
          }
        }
        setBootError({ type: 'vault-missing', damagedCache: true });
        setUnlockBusy(false);
        return;
      }
      // Unusable cached snapshot for Recreate: keep cache untouched, offer credential download or damaged notice.
      if (cache && cacheRes.status === 'ok') {
        setBootError({ type: 'vault-missing', damagedCache: true });
        setUnlockBusy(false);
        return;
      }
      if (cacheRes.status === 'damaged') {
        setBootError({ type: 'vault-missing', damagedCache: true });
        setUnlockBusy(false);
        return;
      }
      sessionRef.current = { dekKey: dek, keys: keysVal.keys };
      finishUnlocked({
        uid, vault: { schema: 1, portfolios: [] }, keysRow: keysVal.keys, baseVersion: 0, base: null,
        cacheClean: null, profileDirty: false, serverPrefs: normalizeProfilePrefs(clientProfileRef.current), cache: null,
      });
      vaultRef.current = null;
      setOverlayState({ type: 'missing', noCache: true });
      setUnlockBusy(false);
      return;
    }

    // server row present: decrypt + validate
    let serverDecrypted;
    try {
      serverDecrypted = await decryptVault(vres.row.nonce, vres.row.ciphertext, dek, vaultAad(uid, vres.row.version));
    } catch (e) {
      if (epoch !== epochRef.current) { setUnlockBusy(false); return; }
      setBootError({ type: 'format-corrupted', message: e?.message || 'The stored vault could not be decrypted.' });
      setUnlockBusy(false);
      return;
    }
    const serverVal = validateVault(serverDecrypted);
    if (!serverVal.ok) {
      setBootError({ type: 'format-corrupted', message: serverVal.error });
      setUnlockBusy(false);
      return;
    }
    if (JSON.stringify(serverDecrypted) !== JSON.stringify(serverVal.vault)) setUiNotice('Vault details normalized');
    const serverRef = { version: vres.row.version, nonce: vres.row.nonce, sha256: await sha256Hex(vres.row.ciphertext) };
    const serverRow = vres.row;
    const serverPrefs = normalizeProfilePrefs(clientProfileRef.current);
    const cleanServerSnap = { version: serverRow.version, nonce: serverRow.nonce, ciphertext: serverRow.ciphertext };

    if (credIsRecovery) {
      // Vault exists and decrypts: proceed to forced reset without writing keys/cache yet.
      sessionRef.current = { dekKey: dek, keys: keysVal.keys };
      forceResetRef.current = { pending: true, pendingArgs: null, keysRow: keysVal.keys, uid };
      finishUnlocked({
        uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version,
        base: serverRef, cacheClean: cleanServerSnap,
        profileDirty: !!(cacheUsable && cacheUsable.profileDirty),
        serverPrefs, cache: cacheUsable,
      });
      setUnlockBusy(false);
      return;
    }

    sessionRef.current = { dekKey: dek, keys: keysVal.keys };
    if (!cache || !cacheWrapMismatch || cacheDecrypted) refreshCacheKeys(keysVal.keys);

    const adoptServer = async ({ profileDirty = false } = {}) => {
      finishUnlocked({
        uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version,
        base: serverRef, cacheClean: cleanServerSnap, profileDirty,
        serverPrefs: profileDirty && cacheUsable ? normalizeProfilePrefs(cacheUsable.profile) : serverPrefs,
        cache: cacheUsable,
      });
      checkLeftovers(uid);
    };

    if (cacheRes.status === 'damaged') {
      setCacheStatusAndRef('damaged', null);
      finishUnlocked({
        uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version,
        base: serverRef, cacheClean: cleanServerSnap,
        profileDirty: false, serverPrefs, cache: null,
      });
      setOverlayState({ type: 'cache-damaged' });
      setUnlockBusy(false);
      return;
    }
    if (cacheWrapMismatch && cache && cache.pending && !cacheDecrypted) {
      finishUnlocked({
        uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
        cacheClean: null, profileDirty: !!cache.profileDirty, serverPrefs, cache,
      });
      setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache });
      setUnlockBusy(false);
      return;
    }
    if (!cacheUsable) {
      await adoptServer();
      setUnlockBusy(false);
      return;
    }
    const c = cacheUsable;
    const pending = !!c.pending;
    const decryptCacheVault = async (cObj) => {
      try {
        const d = await decryptVault(cObj.nonce, cObj.ciphertext, dek, vaultAad(uid, cObj.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        const v = validateVault(d);
        return v.ok ? v.vault : null;
      } catch { return null; }
    };
    const cachedRef = c.base || null;
    const matchesBase = !!cachedRef && cachedRef.version === serverRow.version && cachedRef.nonce === serverRow.nonce && cachedRef.sha256 === serverRef.sha256;
    const matchesCachePending = pending && c.version === serverRow.version && c.nonce === serverRow.nonce && (await sha256Hex(c.ciphertext)) === serverRef.sha256;
    const matchesLastSent = pending && c.lastSent && c.lastSent.version === serverRow.version && c.lastSent.nonce === serverRow.nonce && c.lastSent.sha256 === serverRef.sha256;

    if (!pending) {
      if (serverRow.version === c.baseVersion && matchesBase) {
        await adoptServer({ profileDirty: !!c.profileDirty });
        setUnlockBusy(false);
        return;
      }
      if (serverRow.version === c.baseVersion && !matchesBase) {
        const localVault = await decryptCacheVault(c);
        finishUnlocked({
          uid, vault: localVault || serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
          cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        setOverlayState({ type: 'conflict', serverVersion: serverRow.version, error: localVault ? undefined : 'The local cached copy could not be decrypted.' });
        setUnlockBusy(false);
        return;
      }
      if (serverRow.version > c.baseVersion) {
        await adoptServer({ profileDirty: !!c.profileDirty });
        setUnlockBusy(false);
        return;
      }
      if (serverRow.version < c.baseVersion) {
        finishUnlocked({
          uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
          cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        setOverlayState({ type: 'rollback', serverVersion: serverRow.version, cache: c });
        setUnlockBusy(false);
        return;
      }
      await adoptServer({ profileDirty: !!c.profileDirty });
      setUnlockBusy(false);
      return;
    }

    // pending cache
    if (serverRow.version === c.baseVersion) {
      const pendingVault = await decryptCacheVault(c);
      if (!matchesBase) {
        finishUnlocked({
          uid, vault: pendingVault || serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
          cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        if (!pendingVault) setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache: c });
        else setOverlayState({ type: 'conflict', serverVersion: serverRow.version });
        setUnlockBusy(false);
        return;
      }
      if (!pendingVault) {
        finishUnlocked({
          uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
          cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache: c });
        setUnlockBusy(false);
        return;
      }
      finishUnlocked({
        uid, vault: pendingVault, keysRow: keysVal.keys, baseVersion: c.baseVersion, base: serverRef,
        cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
      });
      pendingSnapshotRef.current = { version: c.version, nonce: c.nonce, ciphertext: c.ciphertext, editSeq: editSeqRef.current, baseVersion: c.baseVersion };
      lastSentRef.current = c.lastSent || null;
      dirtyRef.current = true;
      unsentRef.current = false;
      if (c.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        setOverlayState({ type: 'over-limit', stage: 'ciphertext' });
      } else {
        scheduleSaveRef.current?.(0);
      }
      setUnlockBusy(false);
      return;
    }
    if (serverRow.version === c.version) {
      if (matchesCachePending) {
        finishUnlocked({
          uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: c.version, base: serverRef,
          cacheClean: cleanServerSnap, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        setUnlockBusy(false);
        return;
      }
      if (matchesLastSent) {
        // Last sent snapshot landed on server; cached pending snapshot holds newer edits.
        const pendingVault = await decryptCacheVault(c);
        if (pendingVault) {
          finishUnlocked({
            uid, vault: pendingVault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
            cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
          });
          dirtyRef.current = true;
          pendingSnapshotRef.current = null;
          lastSentRef.current = null;
          unsentRef.current = false;
          scheduleSaveRef.current?.(0);
        } else {
          finishUnlocked({
            uid, vault: serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
            cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
          });
          setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache: c });
        }
        setUnlockBusy(false);
        return;
      }
      {
        const pendingVault = await decryptCacheVault(c);
        finishUnlocked({
          uid, vault: pendingVault || serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
          cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
        });
        if (!pendingVault) setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache: c });
        else setOverlayState({ type: 'conflict', serverVersion: serverRow.version });
      }
      setUnlockBusy(false);
      return;
    }
    {
      const pendingVault = await decryptCacheVault(c);
      finishUnlocked({
        uid, vault: pendingVault || serverVal.vault, keysRow: keysVal.keys, baseVersion: serverRow.version, base: serverRef,
        cacheClean: null, profileDirty: !!c.profileDirty, serverPrefs, cache: c,
      });
      if (!pendingVault) setOverlayState({ type: 'cache-mismatch', stage: 'pending', cache: c });
      else setOverlayState({ type: 'conflict', serverVersion: serverRow.version });
    }
    setUnlockBusy(false);
  }, [unlockBusy, unlockMode, unlockRecovery, unlockPassphrase, offlineMode, checkLeftovers, finishUnlocked, refreshCacheKeys, setOfflineFlag, setOverlayState, setUiNotice, changePhase]);

  // ─── Sign out / lock ─────────────────────────────────────────────────────

  const signOut = useCallback(async () => {
    if (!supabase) return;
    voluntarySignOutRef.current = true;
    setIsSigningOut(true);
    const uid = userIdRef.current || userRef.current?.id;
    let flushOk = true;
    try {
      if (inFlightRef.current && inFlightPromiseRef.current) {
        let r;
        try { r = await raceWithTimeout(inFlightPromiseRef.current, 10000); }
        catch (e) { r = { status: 'error', error: e?.message }; }
        flushOk = r?.status === 'saved';
      } else if (dirtyRef.current || pendingSnapshotRef.current || unsentRef.current) {
        if (canAutoSave() && isValidSession()) {
          lastAttemptRef.current = 0;
          const attempt = runSaveAttemptRef.current?.();
          try { await raceWithTimeout(Promise.resolve(attempt), 10000); } catch { /* timeout/error */ }
          flushOk = !dirtyRef.current && !pendingSnapshotRef.current && !inFlightRef.current;
        } else flushOk = false;
      }
    } catch { flushOk = false; }
    if (!flushOk && (dirtyRef.current || pendingSnapshotRef.current || unsentRef.current)) {
      const proceed = window.confirm('Unsaved changes could not be saved. Sign out anyway?');
      if (!proceed) { voluntarySignOutRef.current = false; setIsSigningOut(false); return; }
    }
    let signOutFailed = false;
    try {
      const res = await raceWithTimeout(supabase.auth.signOut({ scope: 'local' }), 5000);
      if (res && res.error) signOutFailed = true;
    } catch { signOutFailed = true; }
    let tok = null;
    try { const k = authTokenKey(); if (k) tok = localStorage.getItem(k); } catch { /* ignore */ }
    if (tok !== null) signOutFailed = true;
    if (signOutFailed) {
      try { supabase.auth.stopAutoRefresh(); } catch { /* ignore */ }
      try { for (const k of authStorageKeys()) localStorage.removeItem(k); } catch { /* ignore */ }
    }
    // Clear only current user's cache + ui prefs after outcome is known.
    if (uid) {
      try { clearVaultCache(uid); } catch { /* ignore */ }
      try { localStorage.removeItem(`investo-ui-${uid}`); } catch { /* ignore */ }
    }
    if (signOutFailed) {
      voluntarySignOutRef.current = false;
      setIsSigningOut(false);
      window.location.reload();
      return;
    }
    voluntarySignOutRef.current = false;
    setIsSigningOut(false);
    bootedUserRef.current = null;
    resetForUserChange();
    enterGuest();
  }, [canAutoSave, enterGuest, isValidSession, resetForUserChange]);

  const lockVault = useCallback(async () => {
    if (accountModeRef.current === 'regular') {
      await signOut();
      return;
    }
    // First mint+write teardown cache snapshot in current epoch
    if (dirtyRef.current || pendingSnapshotRef.current) {
      const teardown = await mintTeardownSnapshot();
      if (!teardown.ok || teardown.written === false) {
        const discard = window.confirm('Could not save a local backup. Discard unsaved edits and lock?');
        if (!discard) return;
      }
    }
    const keepUserObj = userRef.current;
    resetSensitiveState({ keepUser: true, keepPrefs: true });
    userRef.current = keepUserObj;
    setUser(keepUserObj);
    // reload profile prefs from cache for unlock screen
    const cache = readVaultCache(userIdRef.current || keepUserObj?.id);
    if (cache.status === 'ok') {
      applyProfilePrefs(normalizeProfilePrefs(cache.cache.profile));
      setCacheStatusAndRef('ok', cache.cache);
    } else if (cache.status === 'damaged') {
      setCacheStatusAndRef('damaged', null);
      setCacheDamagedNotice(true);
    }
    setUnlockPassphrase(''); setUnlockRecovery(''); setUnlockError(null);
    changePhase('unlock');
  }, [applyProfilePrefs, changePhase, mintTeardownSnapshot, resetSensitiveState, signOut]);

  // ─── Retry / conflict / missing / rollback handlers ─────────────────────

  const handleTerminalRetry = useCallback(async () => {
    if (!isValidSession()) return;
    if (accountModeRef.current === 'regular') {
      setOverlayState(null);
      backoffMsRef.current = 5000;
      lastAttemptRef.current = 0;
      if (dirtyRef.current || unsentRef.current) scheduleSaveRef.current?.(0);
      return;
    }
    const ov = overlayRef.current;
    const uid = userIdRef.current;
    if (!uid) return;
    if (ov && ov.type === 'error' && ov.retryMissingInsert) {
      setOverlayState(null);
      await recreateWithKeysRef.current?.(uid, ov.retryMissingInsert.keysRow);
      return;
    }
    if (!ov || ov.type !== 'terminal') {
      backoffMsRef.current = 5000;
      lastAttemptRef.current = 0;
      setOverlayState(null);
      if (!pendingSnapshotRef.current && !dirtyRef.current) {
        const cache = readVaultCache(uid);
        if (cache.status === 'ok' && cache.cache.pending) {
          pendingSnapshotRef.current = { version: cache.cache.version, nonce: cache.cache.nonce, ciphertext: cache.cache.ciphertext, editSeq: editSeqRef.current, baseVersion: cache.cache.baseVersion };
          lastSentRef.current = cache.cache.lastSent;
          dirtyRef.current = true;
        }
      }
      scheduleSaveRef.current?.(0);
      return;
    }
    if (syncingRef.current || inFlightRef.current) return;
    clearTimeout(retryTimerRef.current); retryTimerRef.current = null;
    const epoch = epochRef.current;
    const baseV = baseVersionRef.current;
    syncingRef.current = true;
    try {
      let snapshot;
      let seq;
      if (dirtyRef.current) {
        const minted = await mintSnapshot(uid, baseV);
        if (epoch !== epochRef.current) return;
        if (!minted) return;
        snapshot = { version: minted.version, nonce: minted.nonce, ciphertext: minted.ciphertext };
        seq = editSeqRef.current;
        pendingSnapshotRef.current = { ...snapshot, editSeq: seq, baseVersion: baseV };
      } else {
        let existing = pendingSnapshotRef.current;
        if (!existing) {
          const cacheRes = readVaultCache(uid);
          if (cacheRes.status === 'ok' && cacheRes.cache.pending) {
            existing = { version: cacheRes.cache.version, nonce: cacheRes.cache.nonce, ciphertext: cacheRes.cache.ciphertext, editSeq: editSeqRef.current, baseVersion: cacheRes.cache.baseVersion };
            lastSentRef.current = cacheRes.cache.lastSent || null;
          }
        }
        if (!existing || existing.version !== baseV + 1) {
          setOverlayState(null);
          scheduleSaveRef.current?.(0);
          return;
        }
        snapshot = { version: existing.version, nonce: existing.nonce, ciphertext: existing.ciphertext };
        seq = existing.editSeq ?? editSeqRef.current;
        pendingSnapshotRef.current = { ...snapshot, editSeq: seq, baseVersion: baseV };
      }
      if (snapshot.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        pendingSnapshotRef.current = { ...snapshot, editSeq: seq, overLimit: true, baseVersion: baseV };
        writePendingCacheDoc(snapshot);
        if (editSeqRef.current === seq) unsentRef.current = false;
        setOverlayState({ type: 'over-limit', stage: 'ciphertext' });
        return;
      }
      const digest = await sha256Hex(snapshot.ciphertext);
      if (epoch !== epochRef.current) return;
      const sentRef = { version: snapshot.version, nonce: snapshot.nonce, sha256: digest };
      lastSentRef.current = sentRef;
      pendingSnapshotRef.current = { ...snapshot, editSeq: seq, baseVersion: baseV };
      writePendingCacheDoc(snapshot, { baseVersion: baseV, base: baseRef.current, lastSent: sentRef });
      inFlightRef.current = true;
      const p = saveVault(supabase, uid, baseV, snapshot, sentRef, sessionRef.current);
      inFlightPromiseRef.current = p;
      let result;
      try {
        result = await p;
      } catch (e) {
        result = { status: 'error', error: e?.message || 'Save failed', offline: true };
      }
      if (epoch !== epochRef.current) return;
      inFlightRef.current = false;
      inFlightPromiseRef.current = null;
      if (result.status === 'saved') {
        baseVersionRef.current = snapshot.version;
        baseRef.current = sentRef;
        cleanSnapshotRef.current = snapshot;
        pendingSnapshotRef.current = null;
        lastSentRef.current = null;
        backoffMsRef.current = 5000;
        lastAttemptRef.current = 0;
        if (editSeqRef.current === seq) {
          dirtyRef.current = false;
          unsentRef.current = false;
        }
        writeCleanCacheDoc();
        setOverLimitState(null);
        setOverlayState(null);
        if (dirtyRef.current || editSeqRef.current !== seq) scheduleSaveRef.current?.(0);
      } else if (result.status === 'conflict') {
        setOverlayState({ type: 'conflict', serverVersion: result.serverVersion || 0 });
      } else if (result.status === 'missing') {
        setOverlayState({ type: 'missing' });
      } else if (result.status === 'rekeyed') {
        setOverlayState({ type: 'rekeyed' });
      } else if (result.status === 'terminal') {
        setOverlayState({ type: 'terminal', error: result.error || 'Sync authorization failed' });
      } else {
        if (result.offline) setOfflineFlag(true);
        setOverlayState({ type: 'terminal', error: result.error || 'Sync failed. Retry manually or sign out.' });
      }
    } finally {
      syncingRef.current = false;
    }
  }, [isValidSession, mintSnapshot, setOfflineFlag, setOverlayState, writeCleanCacheDoc, writePendingCacheDoc]);

  const handleOverwriteServer = useCallback(async (intentArg = null) => {
    const uid = userIdRef.current;
    const ov = overlayRef.current;
    const serverVersion = intentArg?.serverVersion ?? ov?.serverVersion;
    if (!uid || !vaultRef.current || !sessionRef.current.dekKey || serverVersion == null) return;
    // Stale-DEK guard
    const [kv, vr] = await Promise.all([fetchVaultKeys(supabase, uid), fetchVault(supabase, uid)]);
    if (!kv.ok || !vr.ok) { setOverlayState({ type: 'conflict', serverVersion, error: kv.error || vr.error || 'Could not verify server vault' }); return; }
    if (!kv.row) { setOverlayState({ type: 'missing-keys' }); return; }
    if (!vr.row) { setOverlayState({ type: 'missing' }); return; }
    const kVal = validateVaultKeysRow(kv.row, uid);
    if (!kVal.ok) { setOverlayState({ type: 'rekeyed' }); return; }
    try {
      const dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version));
      const val = validateVault(dec);
      if (!val.ok) throw new Error('invalid');
      refreshCacheKeys(kVal.keys);
    } catch { setOverlayState({ type: 'rekeyed' }); return; }
    if (vr.row.version !== serverVersion) { setOverlayState({ type: 'conflict', serverVersion: vr.row.version }); return; }
    const targetVersion = serverVersion + 1;
    const serverRef = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
    const markOverLimit = (stage) => {
      const intent = { mode: 'overwrite', serverVersion };
      overLimitIntentRef.current = intent;
      dirtyRef.current = true;
      setOverlayState({ type: 'over-limit', stage, intent });
    };
    let snap;
    try {
      snap = await encryptVault(vaultRef.current, sessionRef.current.dekKey, vaultAad(uid, targetVersion));
    } catch (e) {
      if (String(e?.message || '').includes('plaintext exceeds')) markOverLimit('plaintext');
      else setOverlayState({ type: 'conflict', serverVersion, error: e?.message });
      return;
    }
    if (snap.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
      pendingSnapshotRef.current = { version: targetVersion, nonce: snap.nonce, ciphertext: snap.ciphertext, editSeq: editSeqRef.current, baseVersion: serverVersion, overLimit: true };
      writePendingCacheDoc({ version: targetVersion, nonce: snap.nonce, ciphertext: snap.ciphertext }, { baseVersion: serverVersion, base: serverRef, lastSent: null });
      markOverLimit('ciphertext');
      return;
    }
    const ref = { version: targetVersion, nonce: snap.nonce, sha256: await sha256Hex(snap.ciphertext) };
    const snapshot = { version: targetVersion, nonce: snap.nonce, ciphertext: snap.ciphertext };
    pendingSnapshotRef.current = { ...snapshot, editSeq: editSeqRef.current, baseVersion: serverVersion };
    lastSentRef.current = ref;
    writePendingCacheDoc(snapshot, { baseVersion: serverVersion, base: serverRef, lastSent: ref });
    const res = await saveVault(supabase, uid, serverVersion, snapshot, ref, sessionRef.current);
    if (res.status === 'saved') {
      baseVersionRef.current = targetVersion;
      baseRef.current = ref;
      lastSentRef.current = null;
      dirtyRef.current = false;
      unsentRef.current = false;
      pendingSnapshotRef.current = null;
      overLimitIntentRef.current = null;
      overLimitResumeRef.current = null;
      cleanSnapshotRef.current = snapshot;
      writeCleanCacheDoc();
      setOverLimitState(null);
      setOverlayState(null);
    } else if (res.status === 'conflict') setOverlayState({ type: 'conflict', serverVersion: res.serverVersion || targetVersion });
    else if (res.status === 'missing') setOverlayState({ type: 'missing' });
    else if (res.status === 'terminal') setOverlayState({ type: 'terminal', error: res.error });
    else if (res.status === 'rekeyed') setOverlayState({ type: 'rekeyed' });
    else setOverlayState({ type: 'conflict', serverVersion, error: res.error || 'Save failed' });
  }, [refreshCacheKeys, setOverlayState, writeCleanCacheDoc, writePendingCacheDoc]);
  overwriteRef.current = handleOverwriteServer;

  const handleReloadLatest = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid || !sessionRef.current.dekKey) return;
    const newEpoch = epochRef.current + 1;
    epochRef.current = newEpoch;
    clearSyncTimers();
    cancelPendingUndo();
    const prevOv = overlayRef.current;
    const failOnSameModal = (msg) => {
      if (prevOv && ['conflict', 'rollback', 'rekeyed', 'cache-mismatch'].includes(prevOv.type)) {
        setOverlayState({ ...prevOv, error: msg });
      } else {
        setOverlayState({ type: 'format-corrupted', message: msg, reloadable: true });
      }
    };
    const vres = await fetchVault(supabase, uid);
    if (epochRef.current !== newEpoch) return;
    if (!vres.ok) { failOnSameModal(vres.offline ? 'Could not reach sync service. Retry.' : (vres.error || 'Could not reload')); return; }
    if (!vres.row) { setOverlayState({ type: 'missing' }); return; }
    let dec;
    try {
      dec = await decryptVault(vres.row.nonce, vres.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vres.row.version));
    } catch (e) {
      setOverlayState({ type: 'format-corrupted', message: e?.message || 'The stored vault could not be decrypted.', reloadable: true });
      return;
    }
    const val = validateVault(dec);
    if (!val.ok) { setOverlayState({ type: 'format-corrupted', message: val.error, reloadable: true }); return; }
    const ref = { version: vres.row.version, nonce: vres.row.nonce, sha256: await sha256Hex(vres.row.ciphertext) };
    baseVersionRef.current = vres.row.version;
    baseRef.current = ref;
    lastSentRef.current = null;
    pendingSnapshotRef.current = null;
    dirtyRef.current = false;
    unsentRef.current = false;
    overLimitIntentRef.current = null;
    overLimitResumeRef.current = null;
    inFlightRef.current = false;
    inFlightPromiseRef.current = null;
    backoffMsRef.current = 5000;
    const cleanSnap = { version: vres.row.version, nonce: vres.row.nonce, ciphertext: vres.row.ciphertext };
    cleanSnapshotRef.current = cleanSnap;
    vaultRef.current = val.vault;
    const checked = [...checkedIdsRef.current].filter((id) => val.vault.portfolios.some((p) => p.id === id));
    if (checked.length === 0 && val.vault.portfolios[0]) checked.push(val.vault.portfolios[0].id);
    const active = checked.includes(activePidRef.current) ? activePidRef.current : checked[0];
    hydrateFromVaultDoc(val.vault, checked, active);
    setOverlayState(null);
    writeCleanCacheDoc();
  }, [cancelPendingUndo, clearSyncTimers, hydrateFromVaultDoc, setOverlayState, writeCleanCacheDoc]);

  // Missing recreate
  const handleMissingRecreate = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid || !vaultRef.current || !sessionRef.current.dekKey) return;
    const kv = await fetchVaultKeys(supabase, uid);
    if (!kv.ok) { setOverlayState({ type: 'missing', error: kv.error || (kv.offline ? 'Could not reach sync service' : 'Could not verify vault keys') }); return; }
    if (!kv.row) { setOverlayState({ type: 'missing-keys' }); return; }
    const kVal = validateVaultKeysRow(kv.row, uid);
    if (!kVal.ok) { setOverlayState({ type: 'vault-unavailable', error: kVal.error }); return; }
    if (keysWrapEqual(kVal.keys, sessionRef.current.keys)) {
      await recreateWithKeysRef.current?.(uid, kVal.keys);
      return;
    }
    // Wrap fields differ: proof of same DEK is decrypting/validating the server vault row.
    const vr = await fetchVault(supabase, uid);
    if (!vr.ok) { setOverlayState({ type: 'missing', error: vr.error || (vr.offline ? 'Could not reach sync service' : 'Could not verify server vault') }); return; }
    if (!vr.row) {
      setCredModal({ mode: 'recreate-cred', keysRow: kVal.keys });
      return;
    }
    try {
      const dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version));
      const val = validateVault(dec);
      if (!val.ok) throw new Error('invalid');
    } catch {
      setOverlayState({ type: 'rekeyed' });
      return;
    }
    sessionRef.current.keys = kVal.keys;
    refreshCacheKeys(kVal.keys);
    await recreateWithKeysRef.current?.(uid, kVal.keys);
  }, [refreshCacheKeys, setOverlayState]);

  const recreateWithKeys = useCallback(async (uid, keysRow, extraPriorRefs = null, intentArg = null) => {
    const baseV = baseVersionRef.current;
    const version = baseV + 1;
    const viaSave = !!intentArg?.viaSave;
    sessionRef.current.keys = keysRow;
    const intent = { mode: 'missing', keysRow, extraPriorRefs, viaSave };
    const markOverLimit = (stage) => {
      overLimitIntentRef.current = intent;
      dirtyRef.current = true;
      setOverlayState({ type: 'over-limit', stage, intent });
    };
    let snap;
    try {
      snap = await encryptVault(vaultRef.current, sessionRef.current.dekKey, vaultAad(uid, version));
    } catch (e) {
      if (String(e?.message || '').includes('plaintext exceeds')) markOverLimit('plaintext');
      else setOverlayState({ type: 'missing', error: e?.message });
      return;
    }
    if (snap.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
      pendingSnapshotRef.current = { version, nonce: snap.nonce, ciphertext: snap.ciphertext, editSeq: editSeqRef.current, baseVersion: baseV, overLimit: true };
      writePendingCacheDoc({ version, nonce: snap.nonce, ciphertext: snap.ciphertext }, { baseVersion: baseV, base: baseRef.current, lastSent: null });
      markOverLimit('ciphertext');
      return;
    }
    const ref = { version, nonce: snap.nonce, sha256: await sha256Hex(snap.ciphertext) };
    const prior = [];
    const pushRef = (r) => { if (r && r.version && r.nonce && r.sha256 && !refsEqualRef(r, ref) && !prior.some((x) => refsEqualRef(x, r))) prior.push(r); };
    if (extraPriorRefs) extraPriorRefs.forEach(pushRef);
    else { pushRef(lastSentRef.current); pushRef(baseRef.current); }
    lastSentRef.current = ref;
    const snapshot = { version, nonce: snap.nonce, ciphertext: snap.ciphertext };
    pendingSnapshotRef.current = { ...snapshot, editSeq: editSeqRef.current, baseVersion: baseV };
    writePendingCacheDoc(snapshot);
    const res = viaSave
      ? await saveVault(supabase, uid, baseV, snapshot, ref, sessionRef.current)
      : await insertVaultSnapshot(supabase, uid, baseV, snapshot, prior, sessionRef.current);
    if (res.status === 'saved') {
      baseVersionRef.current = version;
      baseRef.current = ref;
      lastSentRef.current = null;
      dirtyRef.current = false;
      unsentRef.current = false;
      pendingSnapshotRef.current = null;
      overLimitIntentRef.current = null;
      overLimitResumeRef.current = null;
      cleanSnapshotRef.current = snapshot;
      writeCleanCacheDoc();
      setOverLimitState(null);
      setOverlayState(null);
      return;
    }
    if (res.status === 'prior_matched' && res.server) {
      baseVersionRef.current = res.server.version;
      baseRef.current = res.server;
      lastSentRef.current = null;
      pendingSnapshotRef.current = null;
      overLimitIntentRef.current = null;
      overLimitResumeRef.current = null;
      // The row already exists at the prior version: re-mint fresh and CAS-update it.
      await recreateWithKeys(uid, keysRow, [res.server], { ...(intentArg || {}), viaSave: true });
      return;
    }
    if (res.status === 'conflict') setOverlayState({ type: 'conflict', serverVersion: res.serverVersion || 1 });
    else if (res.status === 'missing') setOverlayState({ type: 'missing', error: res.error || 'Server copy missing' });
    else if (res.status === 'rekeyed') setOverlayState({ type: 'rekeyed' });
    else if (res.status === 'terminal') setOverlayState({ type: 'terminal', error: res.error });
    else setOverlayState({ type: 'missing', error: res.error || 'Could not recreate vault' });
  }, [setOverlayState, writeCleanCacheDoc, writePendingCacheDoc]);
  recreateWithKeysRef.current = recreateWithKeys;

  // Rollback handlers
  const handleRollbackUseServer = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid || !sessionRef.current.dekKey) return;
    const [kv, vr] = await Promise.all([fetchVaultKeys(supabase, uid), fetchVault(supabase, uid)]);
    if (!kv.ok || !vr.ok) { setOverlayState({ type: 'rollback', serverVersion: overlayRef.current?.serverVersion ?? 0, error: kv.error || vr.error || 'Could not verify server vault' }); return; }
    if (!kv.row) { setOverlayState({ type: 'missing-keys' }); return; }
    if (!vr.row) { setOverlayState({ type: 'missing' }); return; }
    const kVal = validateVaultKeysRow(kv.row, uid);
    if (!kVal.ok) { setOverlayState({ type: 'rekeyed' }); return; }
    let dec;
    try { dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version)); }
    catch { setOverlayState({ type: 'rekeyed' }); return; }
    const val = validateVault(dec);
    if (!val.ok) { setOverlayState({ type: 'format-corrupted', message: val.error }); return; }
    sessionRef.current.keys = kVal.keys;
    refreshCacheKeys(kVal.keys);
    const ref = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
    clearSyncTimers();
    cancelPendingUndo();
    baseVersionRef.current = vr.row.version; baseRef.current = ref; lastSentRef.current = null;
    pendingSnapshotRef.current = null; dirtyRef.current = false; unsentRef.current = false;
    overLimitIntentRef.current = null; overLimitResumeRef.current = null;
    cleanSnapshotRef.current = { version: vr.row.version, nonce: vr.row.nonce, ciphertext: vr.row.ciphertext };
    vaultRef.current = val.vault;
    const checked = [...checkedIdsRef.current].filter((id) => val.vault.portfolios.some((p) => p.id === id));
    if (checked.length === 0 && val.vault.portfolios[0]) checked.push(val.vault.portfolios[0].id);
    hydrateFromVaultDoc(val.vault, checked, checked.includes(activePidRef.current) ? activePidRef.current : checked[0]);
    writeCleanCacheDoc();
    setOverLimitState(null);
    setOverlayState(null);
  }, [cancelPendingUndo, clearSyncTimers, hydrateFromVaultDoc, refreshCacheKeys, setOverlayState, writeCleanCacheDoc]);

  const handleRollbackRestore = useCallback(async (intentArg = null) => {
    const uid = userIdRef.current;
    const serverVersion = intentArg?.serverVersion ?? overlayRef.current?.serverVersion ?? 0;
    const [kv, vr] = await Promise.all([fetchVaultKeys(supabase, uid), fetchVault(supabase, uid)]);
    if (!kv.ok || !vr.ok) { setOverlayState({ type: 'rollback', serverVersion, error: kv.error || vr.error || 'Could not verify vault keys' }); return; }
    if (!kv.row) { setOverlayState({ type: 'missing-keys' }); return; }
    if (!vr.row) { setOverlayState({ type: 'missing' }); return; }
    const kVal = validateVaultKeysRow(kv.row, uid);
    if (!kVal.ok) { setOverlayState({ type: 'rekeyed' }); return; }
    try {
      const dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version));
      const val = validateVault(dec);
      if (!val.ok) throw new Error('invalid');
      refreshCacheKeys(kVal.keys);
    } catch { setOverlayState({ type: 'rekeyed' }); return; }
    if (vr.row.version !== serverVersion) {
      if (vr.row.version >= baseVersionRef.current) setOverlayState({ type: 'conflict', serverVersion: vr.row.version });
      else setOverlayState({ type: 'rollback', serverVersion: vr.row.version });
      return;
    }
    let cachedVault;
    if (intentArg) {
      cachedVault = vaultRef.current;
    } else {
      const cacheRes = readVaultCache(uid);
      if (cacheRes.status !== 'ok' || cacheRes.cache.pending) {
        setOverlayState({ type: 'rollback', serverVersion, error: 'The local cached copy is no longer available to restore.' });
        return;
      }
      const rc = cacheRes.cache;
      try {
        const decCache = await decryptVault(rc.nonce, rc.ciphertext, sessionRef.current.dekKey, vaultAad(uid, rc.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        const valCache = validateVault(decCache);
        if (!valCache.ok) throw new Error(valCache.error || 'invalid');
        cachedVault = valCache.vault;
      } catch {
        setOverlayState({ type: 'rollback', serverVersion, error: 'The local cached copy could not be decrypted or validated.' });
        return;
      }
      clearSyncTimers();
      cancelPendingUndo();
      vaultRef.current = cachedVault;
      const checked0 = [...checkedIdsRef.current].filter((id) => cachedVault.portfolios.some((p) => p.id === id));
      if (checked0.length === 0 && cachedVault.portfolios[0]) checked0.push(cachedVault.portfolios[0].id);
      hydrateFromVaultDoc(cachedVault, checked0, checked0.includes(activePidRef.current) ? activePidRef.current : checked0[0]);
    }
    if (!cachedVault) { setOverlayState({ type: 'rollback', serverVersion, error: 'No local copy to restore.' }); return; }
    const targetV = serverVersion + 1;
    const serverRef = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
    const markOverLimit = (stage) => {
      const intent = { mode: 'rollback', serverVersion };
      overLimitIntentRef.current = intent;
      dirtyRef.current = true;
      setOverlayState({ type: 'over-limit', stage, intent });
    };
    let snap;
    try { snap = await encryptVault(cachedVault, sessionRef.current.dekKey, vaultAad(uid, targetV)); }
    catch (e) {
      if (String(e?.message || '').includes('plaintext exceeds')) markOverLimit('plaintext');
      else setOverlayState({ type: 'rollback', serverVersion, error: e?.message });
      return;
    }
    if (snap.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
      pendingSnapshotRef.current = { version: targetV, nonce: snap.nonce, ciphertext: snap.ciphertext, editSeq: editSeqRef.current, baseVersion: serverVersion, overLimit: true };
      writePendingCacheDoc({ version: targetV, nonce: snap.nonce, ciphertext: snap.ciphertext }, { baseVersion: serverVersion, base: serverRef, lastSent: null });
      markOverLimit('ciphertext');
      return;
    }
    const ref = { version: targetV, nonce: snap.nonce, sha256: await sha256Hex(snap.ciphertext) };
    const snapshot = { version: targetV, nonce: snap.nonce, ciphertext: snap.ciphertext };
    pendingSnapshotRef.current = { ...snapshot, editSeq: editSeqRef.current, baseVersion: serverVersion };
    lastSentRef.current = ref;
    writePendingCacheDoc(snapshot, { baseVersion: serverVersion, base: serverRef, lastSent: ref });
    const res = await saveVault(supabase, uid, serverVersion, snapshot, ref, sessionRef.current);
    if (res.status === 'saved') {
      baseVersionRef.current = targetV; baseRef.current = ref; lastSentRef.current = null;
      dirtyRef.current = false; unsentRef.current = false; pendingSnapshotRef.current = null;
      overLimitIntentRef.current = null; overLimitResumeRef.current = null;
      cleanSnapshotRef.current = { version: targetV, nonce: snap.nonce, ciphertext: snap.ciphertext };
      writeCleanCacheDoc(); setOverLimitState(null); setOverlayState(null);
    } else if (res.status === 'conflict') setOverlayState({ type: 'conflict', serverVersion: res.serverVersion || targetV });
    else if (res.status === 'missing') setOverlayState({ type: 'missing' });
    else if (res.status === 'rekeyed') setOverlayState({ type: 'rekeyed' });
    else if (res.status === 'terminal') setOverlayState({ type: 'terminal', error: res.error });
    else setOverlayState({ type: 'rollback', serverVersion, error: res.error || 'Save failed' });
  }, [cancelPendingUndo, clearSyncTimers, hydrateFromVaultDoc, refreshCacheKeys, setOverlayState, writeCleanCacheDoc, writePendingCacheDoc]);
  rollbackRestoreRef.current = handleRollbackRestore;

  // Cached local copy credential decrypt (download / discard flows)
  const decryptWithCachedCredential = useCallback(async (uid, cache, credType, cred) => {
    const keysVal = validateVaultKeysRow(cache.keys, uid);
    if (!keysVal.ok) { const e = new Error('Cached copy is damaged'); e.kind = 'damaged'; throw e; }
    const k = keysVal.keys;
    const credErr = () => {
      const e = new Error(credType === 'recovery' ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data');
      e.kind = 'cred';
      return e;
    };
    let raw = null;
    let dek;
    try {
      let kek;
      if (credType === 'recovery') {
        let norm;
        try { norm = normalizeRecoveryCode(cred); } catch { throw credErr(); }
        kek = await deriveKek(norm, k.recovery_salt, k.iterations, k.key_version);
        raw = await unwrapDek(k.recovery_wrapped_dek, k.recovery_nonce, kek, recoveryAad(uid, k.key_version));
      } else {
        kek = await deriveKek(cred, k.salt, k.iterations, k.key_version);
        raw = await unwrapDek(k.wrapped_dek, k.wrapped_nonce, kek, dekAad(uid, k.key_version));
      }
      dek = await importDekKey(raw);
    } catch (e) {
      if (e && e.kind === 'cred') throw e;
      throw credErr();
    } finally {
      if (raw) raw.fill(0);
    }
    let dec;
    try {
      dec = await decryptVault(cache.nonce, cache.ciphertext, dek, vaultAad(uid, cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
    } catch {
      const e = new Error('Cached copy is damaged'); e.kind = 'damaged'; throw e;
    }
    const val = validateVault(dec);
    if (!val.ok) { const e = new Error('Cached copy is damaged'); e.kind = 'damaged'; throw e; }
    return val.vault;
  }, []);

  const handleCachedDownload = useCallback(async (credType, cred) => {
    const uid = userIdRef.current || userRef.current?.id;
    const cacheRes = readVaultCache(uid);
    if (cacheRes.status !== 'ok') return { ok: false, error: 'Local encrypted backup is damaged' };
    try {
      const vault = await decryptWithCachedCredential(uid, cacheRes.cache, credType, cred);
      exportVaultBackup(vault);
      setCredModal((m) => m ? { ...m, downloaded: true, error: null } : m);
      return { ok: true };
    } catch (e) {
      const msg = e?.kind === 'cred'
        ? (credType === 'recovery' ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data')
        : 'Cached copy is damaged';
      setCredModal((m) => m ? { ...m, downloaded: false, error: msg } : m);
      return { ok: false, error: msg };
    }
  }, [decryptWithCachedCredential]);

  const handleCacheDiscardContinue = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid) return;
    if (!window.confirm('This discards the local pending copy permanently; have you downloaded a backup?')) return;
    const epoch = epochRef.current;
    const showErr = (msg) => {
      if (epoch !== epochRef.current) return;
      setCredModal((m) => m ? { ...m, error: msg } : m);
      const ov = overlayRef.current;
      if (ov && ov.type === 'cache-mismatch') setOverlayState({ ...ov, error: msg });
    };
    const kv = await fetchVaultKeys(supabase, uid);
    if (epoch !== epochRef.current) return;
    if (!kv.ok || !kv.row) { showErr(kv.offline ? 'Could not reach sync service. Retry.' : (kv.error || 'Could not load vault keys')); return; }
    const kVal = validateVaultKeysRow(kv.row, uid);
    if (!kVal.ok) { showErr('Vault unavailable'); return; }
    if (!sessionRef.current.dekKey) { showErr('Unlock credentials required'); return; }
    const vr = await fetchVault(supabase, uid);
    if (epoch !== epochRef.current) return;
    if (!vr.ok) { showErr(vr.offline ? 'Could not reach sync service. Retry.' : (vr.error || 'Could not reach server')); return; }
    if (!vr.row) { setOverlayState({ type: 'missing' }); setCredModal(null); return; }
    let dec;
    try { dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version)); }
    catch { showErr('Server vault could not be decrypted'); return; }
    const val = validateVault(dec);
    if (!val.ok) { showErr(val.error || 'Invalid server vault'); return; }
    sessionRef.current = { dekKey: sessionRef.current.dekKey, keys: kVal.keys };
    const ref = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
    if (epoch !== epochRef.current) return;
    const cleanSnap = { version: vr.row.version, nonce: vr.row.nonce, ciphertext: vr.row.ciphertext };
    baseVersionRef.current = vr.row.version; baseRef.current = ref; lastSentRef.current = null; pendingSnapshotRef.current = null;
    cleanSnapshotRef.current = cleanSnap; dirtyRef.current = false; unsentRef.current = false;
    vaultRef.current = val.vault;
    const checked = [...checkedIdsRef.current].filter((id) => val.vault.portfolios.some((p) => p.id === id));
    if (checked.length === 0 && val.vault.portfolios[0]) checked.push(val.vault.portfolios[0].id);
    hydrateFromVaultDoc(val.vault, checked, checked.includes(activePidRef.current) ? activePidRef.current : checked[0]);
    cacheStatusRef.current = 'ok';
    writeCleanCacheDoc({ keys: kVal.keys });
    setCredModal(null);
    setOverlayState(null);
  }, [hydrateFromVaultDoc, setOverlayState, writeCleanCacheDoc]);

  const handleDeleteDamagedCache = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid) return;
    const ok = window.confirm('Delete the damaged local encrypted backup? This cannot be undone.');
    if (!ok) return;
    clearVaultCache(uid);
    setCacheStatusAndRef('absent', null);
    setCacheDamagedNotice(false);
    setIncompleteRestore(null);
    if (overlayRef.current && overlayRef.current.type === 'cache-damaged') setOverlayState(null);
    setBootError((b) => (b && b.type === 'cache-damaged' ? null : b));
    if (authPhaseRef.current === 'unlock') {
      if (offlineMode || offlineRef.current) {
        setBootError({ type: 'unreachable' });
      } else if (canWriteCleanCacheAfterDelete()) {
        const base = baseRef.current;
        const clean = cleanSnapshotRef.current;
        if (base && clean && sessionRef.current.keys) {
          const doc = {
            keys: sessionRef.current.keys,
            profile: normalizeProfilePrefs(profilePrefsRef.current),
            profileDirty: !!profileDirtyRef.current,
            pending: !!dirtyRef.current,
            baseVersion: baseVersionRef.current,
            version: dirtyRef.current && pendingSnapshotRef.current ? pendingSnapshotRef.current.version : base.version,
            nonce: dirtyRef.current && pendingSnapshotRef.current ? pendingSnapshotRef.current.nonce : clean.nonce,
            ciphertext: dirtyRef.current && pendingSnapshotRef.current ? pendingSnapshotRef.current.ciphertext : clean.ciphertext,
            base, lastSent: lastSentRef.current,
            ownedLocalKeys: [...ownedLocalKeysRef.current],
          };
          const res = writeVaultCache(uid, doc);
          if (res.ok) { cacheStatusRef.current = 'ok'; cacheRef.current = doc; }
        }
      }
    }
  }, [offlineMode, setOverlayState]);

  function canWriteCleanCacheAfterDelete() {
    return !!sessionRef.current.keys && !!cleanSnapshotRef.current;
  }

  const openLocalVaultToReduce = useCallback(() => {
    setOverlayState(null);
    // keep overLimitState? Keep visible banner while editing.
  }, [setOverlayState]);

  // ─── Listeners: online / visibility / beforeunload / storage ────────────

  useEffect(() => {
    const onOnline = () => {
      setOfflineFlag(false);
      if (authPhaseRef.current === 'unlocked' && isValidSession()) {
        backoffMsRef.current = 5000;
        lastAttemptRef.current = 0;
        if (profileDirtyRef.current) pushProfile();
        if (dirtyRef.current || pendingSnapshotRef.current) scheduleSaveRef.current?.(0);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (authPhaseRef.current === 'unlocked' && overlayRef.current?.type !== 'terminal' && (dirtyRef.current || pendingSnapshotRef.current)) mintTeardownSnapshot();
      }
    };
    const onPageHide = () => {
      if (authPhaseRef.current === 'unlocked' && overlayRef.current?.type !== 'terminal' && (dirtyRef.current || pendingSnapshotRef.current)) mintTeardownSnapshot();
    };
    const onBeforeUnload = (e) => {
      if (unsentRef.current || inFlightRef.current) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };
    const onStorage = async (e) => {
      if (!e.key) return;
      const authKey = authTokenKey();
      if (authKey && e.key === authKey && e.newValue === null) {
        if (!voluntarySignOutRef.current) {
          // involuntary signed out from other tab
          setUser(null);
        }
        return;
      }
      const uid = userIdRef.current;
      if (!uid || e.key !== `investo-vault-${uid}`) return;
      if (authPhaseRef.current !== 'unlocked' || !sessionRef.current.dekKey) return;
      const cacheRes = readVaultCache(uid);
      if (cacheRes.status !== 'ok') return;
      const c = cacheRes.cache;
      const sigParts = [c.baseVersion, c.version, c.nonce, c.ciphertext, c.base, c.lastSent];
      const sig = JSON.stringify(sigParts);
      if (lastCacheSigRef.current === sig) return;
      if (dirtyRef.current || inFlightRef.current) {
        lastCacheSigRef.current = sig;
        let serverVersion = c.version;
        try {
          const vr0 = await fetchVault(supabase, uid);
          if (vr0.ok && vr0.row) serverVersion = vr0.row.version;
        } catch { /* ignore */ }
        setOverlayState({ type: 'conflict', serverVersion });
        return;
      }
      lastCacheSigRef.current = sig;
      let serverVault = null;
      let serverRef = null;
      const vr = await fetchVault(supabase, uid);
      if (vr.ok && vr.row) {
        try {
          const dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey, vaultAad(uid, vr.row.version));
          const val = validateVault(dec);
          if (!val.ok) { setOverlayState({ type: 'rekeyed' }); return; }
          serverVault = val.vault;
          serverRef = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
        } catch {
          setOverlayState({ type: 'rekeyed' });
          return;
        }
      }
      let adoptedVault = serverVault;
      let adoptedBaseVersion = serverRef ? serverRef.version : null;
      let adoptedBase = serverRef;
      let adoptedClean = serverRef ? { version: vr.row.version, nonce: vr.row.nonce, ciphertext: vr.row.ciphertext } : null;
      let adoptedPending = null;
      if (c.pending) {
        let decP = null;
        try {
          decP = await decryptVault(c.nonce, c.ciphertext, sessionRef.current.dekKey, vaultAad(uid, c.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
        } catch { decP = null; }
        const valP = decP ? validateVault(decP) : { ok: false };
        if (!valP.ok) { setOverlayState({ type: 'cache-mismatch', stage: 'multi-tab' }); return; }
        adoptedVault = valP.vault;
        adoptedBaseVersion = c.baseVersion;
        adoptedBase = c.base;
        adoptedClean = null;
        adoptedPending = c;
      }
      if (!adoptedVault) return;
      baseVersionRef.current = adoptedBaseVersion;
      baseRef.current = adoptedBase;
      lastSentRef.current = adoptedPending ? (adoptedPending.lastSent || null) : null;
      pendingSnapshotRef.current = adoptedPending
        ? { version: adoptedPending.version, nonce: adoptedPending.nonce, ciphertext: adoptedPending.ciphertext, editSeq: editSeqRef.current, baseVersion: adoptedPending.baseVersion }
        : null;
      dirtyRef.current = !!adoptedPending;
      unsentRef.current = false;
      cleanSnapshotRef.current = adoptedClean;
      vaultRef.current = adoptedVault;
      const checked = [...checkedIdsRef.current].filter((id) => adoptedVault.portfolios.some((p) => p.id === id));
      if (checked.length === 0 && adoptedVault.portfolios[0]) checked.push(adoptedVault.portfolios[0].id);
      hydrateFromVaultDoc(adoptedVault, checked, checked.includes(activePidRef.current) ? activePidRef.current : checked[0]);
      if (adoptedPending) scheduleSaveRef.current?.(0);
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('storage', onStorage);
    };
  }, [hydrateFromVaultDoc, isValidSession, mintTeardownSnapshot, pushProfile, setOfflineFlag, setOverlayState]);

  // Reconnect re-resolve session (online)
  useEffect(() => {
    const onOnlineResolve = async () => {
      if (!supabase) return;
      if (authFallbackBlockedRef.current && resolveAuthRef.current) {
        resolveAuthRef.current();
        return;
      }
      try {
        const res = await supabase.auth.getSession();
        const err = res?.error || null;
        if (err && isRetryableAuthError(err)) return;
        const sessUser = res?.data?.session?.user;
        const curId = userRef.current?.id || null;
        if (sessUser?.id && sessUser.id !== curId) setUser(normalizeUser(sessUser));
        else if (!sessUser && curId && !voluntarySignOutRef.current) setUser(null);
      } catch { /* ignore */ }
    };
    window.addEventListener('online', onOnlineResolve);
    return () => window.removeEventListener('online', onOnlineResolve);
  }, []);


  // Track overview panel height for chart sync
  useEffect(() => {
    const el = overviewRef.current;
    if (!el) { setOverviewHeight(0); return; }
    const obs = new ResizeObserver(() => setOverviewHeight(el.offsetHeight));
    obs.observe(el);
    return () => obs.disconnect();
  }, [overviewOpen]);

  // Track stats panel height for history sync
  useEffect(() => {
    const el = statsRef.current;
    if (!el) { setStatsHeight(0); return; }
    const obs = new ResizeObserver(() => {
      const h = el.offsetHeight;
      setStatsHeight(h);
      if (statsOpen && h > 100) statsOpenHeightRef.current = h;
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [statsOpen]);

  // Snap neighboring panels to same height when within threshold
  const SNAP_THRESHOLD = 150; // px
  useLayoutEffect(() => {
    if (!sidebarOpen || transactions.length === 0) return;
    const els = [overviewRef.current, chartRef.current, historyRef.current, statsRef.current];
    // Clear previous snap
    els.forEach(el => { if (el) el.style.minHeight = ''; });
    // Row 1: Overview ↔ Chart
    if (overviewOpen && chartsOpen && els[0] && els[1]) {
      const oh = els[0].offsetHeight;
      const ch = els[1].offsetHeight;
      const diff = Math.abs(oh - ch);
      if (diff > 0 && diff <= SNAP_THRESHOLD) {
        const target = Math.max(oh, ch) + 'px';
        els[0].style.minHeight = target;
        els[1].style.minHeight = target;
      }
    }
    // Row 2: History ↔ Stats
    if (historyOpen && statsOpen && els[2] && els[3]) {
      const hh = els[2].offsetHeight;
      const sh = els[3].offsetHeight;
      const diff = Math.abs(hh - sh);
      if (diff > 0 && diff <= SNAP_THRESHOLD) {
        const target = Math.max(hh, sh) + 'px';
        els[2].style.minHeight = target;
        els[3].style.minHeight = target;
      }
    }
  });

  // ─── Derived ───────────────────────────────────────────────────────────────

  const selectedTickers = useMemo(
    () => [...new Set(transactions.filter((tx) => tx.ticker !== CASH_TICKER).map((tx) => tx.ticker))],
    [transactions],
  );

  const hasCashTx = useMemo(
    () => transactions.some((tx) => tx.ticker === CASH_TICKER),
    [transactions],
  );

  const totalDeposits = useMemo(
    () => transactions.reduce((s, tx) => s + (tx.type === 'buy' || tx.type === 'deposit' ? tx.amount : 0), 0),
    [transactions],
  );
  
  const totalWithdrawals = useMemo(
    () => transactions.reduce((s, tx) => s + (tx.type === 'sell' || tx.type === 'withdraw' ? tx.amount : 0), 0),
    [transactions],
  );

  // Group transactions by ticker for sidebar
  const txByTicker = useMemo(() => {
    const map = {};
    transactions.forEach((tx) => {
      if (!map[tx.ticker]) map[tx.ticker] = [];
      map[tx.ticker].push(tx);
    });
    // Sort each group by date
    Object.values(map).forEach((arr) => arr.sort((a, b) => a.date.localeCompare(b.date)));
    return map;
  }, [transactions]);

  // Tickers that still have a positive balance (market value > 0)
  const ownedTickers = useMemo(() => {
    // NOTE: we intentionally use raw `chartData` here to avoid referencing
    // `convertedChartData` before it is initialized (conversion layer is defined later).
    const lastPoint = chartData[chartData.length - 1];
    return selectedTickers.filter((t) => {
      if (lastPoint && lastPoint[t] != null) return lastPoint[t] > 0;
      // Fallback to net invested if no chart data yet
      const net = (txByTicker[t] || []).reduce(
        (s, tx) => s + (tx.type === 'buy' || tx.type === 'deposit' ? tx.amount : -tx.amount), 0,
      );
      return net > 0;
    });
  }, [selectedTickers, chartData, txByTicker]);

  const visibleTransactions = useMemo(
    () => transactions.filter((tx) => !hiddenAssets.has(tx.ticker)),
    [transactions, hiddenAssets],
  );

  // ─── Search

  const handleSearch = useCallback(async (query) => {
    const q = query.trim();
    if (q.length < 2) { setSearchResults([]); return; }
    const epoch = epochRef.current;
    setIsSearching(true);
    setFetchError(null);
    try {
      const results = await searchTickers(q);
      if (epoch !== epochRef.current) return;
      setSearchResults(results);
    } catch {
      if (epoch === epochRef.current) setFetchError('Search failed. Please try again.');
    } finally {
      if (epoch === epochRef.current) setIsSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!searchQuery.trim()) { setSearchResults([]); setIsSearching(false); return; }
    const t = setTimeout(() => handleSearch(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery, handleSearch]);

  // ─── Modal helpers ─────────────────────────────────────────────────────────

  const handleModalPriceChange = useCallback((value) => {
    setModalPrice(value);
    setPriceTouched(true);
  }, []);

  const openBuyModal = useCallback(() => {
    setModalAmount(DEFAULT_AMOUNT);
    setModalDate(TODAY);
    setModalPrice(null);
    setPriceTouched(false);
    setModalInputMode('amount');
    setModalShares('');
    setEditError(null);
    setStagedAsset(null);
    setModalPortfolioId(portfolioId);
    setModalMode('buy');
  }, [transactions, portfolioId]);

  const openSellModal = useCallback((preselectedTicker = null) => {
    setModalAmount(DEFAULT_AMOUNT);
    setModalDate(TODAY);
    setModalPrice(null);
    setPriceTouched(false);
    setModalInputMode('amount');
    setModalShares('');
    setEditError(null);
    setSellTicker(preselectedTicker);
    setModalPortfolioId(portfolioId);
    setModalMode('sell');
  }, [portfolioId]);

  const openDepositModal = useCallback(() => {
    setModalAmount(DEFAULT_AMOUNT);
    setModalDate(TODAY);
    setModalPrice(null);
    setPriceTouched(false);
    setModalInputMode('amount');
    setModalShares('');
    setEditError(null);
    setModalPortfolioId(portfolioId);
    setModalMode('deposit');
  }, [portfolioId]);

  const openWithdrawModal = useCallback(() => {
    setModalAmount(DEFAULT_AMOUNT);
    setModalDate(TODAY);
    setModalPrice(null);
    setPriceTouched(false);
    setModalInputMode('amount');
    setModalShares('');
    setEditError(null);
    setModalPortfolioId(portfolioId);
    setModalMode('withdraw');
  }, [portfolioId]);

  const openBuyForTicker = useCallback((ticker) => {
    const asset = selectedAssets[ticker];
    if (!asset) return;
    setModalAmount(DEFAULT_AMOUNT);
    setModalDate(TODAY);
    setModalPrice(null);
    setPriceTouched(false);
    setModalInputMode('amount');
    setModalShares('');
    setEditError(null);
    setStagedAsset({ symbol: ticker, name: asset.name });
    setModalPortfolioId(portfolioId);
    setModalMode('buy');
  }, [selectedAssets, transactions, portfolioId]);

  const closeModal = useCallback(() => {
    setModalMode(null);
    setSearchQuery('');
    setSearchResults([]);
    setStagedAsset(null);
    setSellTicker(null);
    setEditingTx(null);
    setModalPortfolioId(null);
    setImportText('');
    setAiImportRows(null);
    setImportAiStatus(null);
    setImportConsolidate(false);
    setEditError(null);
    setPriceTouched(false);
  }, []);

  // Resolve shares from a monetary amount: convert to native currency, divide by native price
  // Uses livePriceCacheRef to avoid hook ordering issues (only called from event handlers)
  const resolveShares = useCallback((ticker, amount, date, priceOverride = null) => {
    const cache = livePriceCacheRef.current;
    const nativePrice = priceOverride ?? cache?.[ticker]?.findLast(p => p.date <= date)?.price ?? null;
    if (nativePrice == null || !Number.isFinite(nativePrice) || nativePrice <= 0) return null;
    // Convert the entered amount (in displayCurrency) to the asset's native currency
    const native = assetCurrencies[ticker];
    let nativeAmount = amount;
    if (native && native !== displayCurrency) {
      let rate = null;
      for (const entry of exchangeRates) {
        if (entry.date <= date) rate = entry.rate;
        else break;
      }
      if (rate != null) {
        if (displayCurrency === 'EUR' && native === 'USD') nativeAmount = amount * rate;
        else if (displayCurrency === 'USD' && native === 'EUR') nativeAmount = amount / rate;
      }
    }
    return { shares: nativeAmount / nativePrice, priceAtEntry: nativePrice };
  }, [assetCurrencies, displayCurrency, exchangeRates]);

  const openEditModal = useCallback((tx) => {
    setEditingTx(tx);
    setEditError(null);
    setPriceTouched(false);
    // For shares-based txs, compute display amount from shares * priceAtEntry * exchange rate
    let amount;
    if (tx.shares != null && tx.priceAtEntry != null && tx.ticker !== CASH_TICKER) {
      const native = assetCurrencies[tx.ticker];
      let rate = 1;
      if (native && native !== displayCurrency) {
        for (const entry of exchangeRates) {
          if (entry.date <= tx.date) rate = entry.rate;
          else break;
        }
        if (native === 'USD' && displayCurrency === 'EUR') rate = 1 / rate;
      }
      amount = Math.round(tx.shares * tx.priceAtEntry * rate * 100) / 100;
    } else if (typeof tx.amount === 'number') {
      amount = tx.amount;
    } else if (typeof tx.amount === 'string' && tx.amount.trim() !== '' && Number.isFinite(Number(tx.amount))) {
      amount = Number(tx.amount);
    } else {
      amount = 0;
    }
    setModalAmount(amount);
    const date = typeof tx.date === 'string' ? tx.date : String(tx.date ?? TODAY);
    setModalDate(date);
    setModalPrice(tx.priceAtEntry ?? tx.price ?? null);
    setModalInputMode('amount');
    let shares = '';
    if (tx.ticker !== CASH_TICKER) {
      if (tx.shares != null) {
        shares = String(Math.round(Number(tx.shares) * 10000) / 10000);
      } else {
        const price = tx.price ?? priceCache?.[tx.ticker]?.findLast(p => p.date <= tx.date)?.price ?? null;
        if (price != null && Number.isFinite(price) && price > 0) shares = String(Math.round((Number(amount) / price) * 10000) / 10000);
      }
    }
    setModalShares(shares);
    setModalPortfolioId(tx.portfolioId || portfolioId);
    setModalMode('edit');
  }, [priceCache, assetCurrencies, displayCurrency, exchangeRates, portfolioId]);

  const saveEdit = useCallback((overrideAmount = null, overrideDate = null, overridePrice = null) => {
    if (!editingTx) return;
    const isCash = editingTx.ticker === CASH_TICKER || editingTx.type === 'deposit' || editingTx.type === 'withdraw';
    const sharesMode = !isCash && modalInputMode === 'shares';
    const rawAmount = overrideAmount !== null ? overrideAmount : modalAmount;
    const numAmount = typeof rawAmount === 'string'
      ? (rawAmount.trim() === '' ? NaN : Number(rawAmount))
      : rawAmount;
    const dateToSave = overrideDate !== null ? overrideDate : modalDate;
    const touched = priceTouched || overridePrice !== null;
    const modalPriceVal = overridePrice !== null ? overridePrice : modalPrice;
    const priceVal = modalPriceVal === '' ? null : modalPriceVal;
    const targetPid = modalPortfolioId || editingTx.portfolioId || portfolioId;
    const sourcePid = editingTx.portfolioId || portfolioId;
    const guestEdit = !vaultRef.current;
    const editId = guestEdit
      ? guestCanonicalTxId(editingTx.id, transactions.filter((t) => t !== editingTx && t.id !== editingTx.id))
      : editingTx.id;
    const base = {
      id: editId,
      ticker: editingTx.ticker,
      type: editingTx.type,
      date: dateToSave,
    };
    let candidate;
    if (isCash) {
      if (!Number.isFinite(numAmount) || numAmount <= 0) { setEditError('Enter a valid amount'); return; }
      const pricePart = touched
        ? (priceVal ?? null)
        : (editingTx.price ?? null);
      candidate = {
        ...base,
        shares: null,
        priceAtEntry: null,
        amount: numAmount,
        currency: editingTx.currency ?? null,
        price: pricePart,
      };
    } else if (sharesMode) {
      const sharesNum = typeof modalShares === 'string' ? Number(modalShares) : modalShares;
      if (!Number.isFinite(sharesNum) || sharesNum <= 0) { setEditError('Enter a valid number of shares'); return; }
      if (modalPriceVal == null || modalPriceVal === '' || !Number.isFinite(Number(modalPriceVal)) || Number(modalPriceVal) < 0) {
        setEditError('Enter a valid price');
        return;
      }
      candidate = {
        ...base,
        shares: sharesNum,
        priceAtEntry: Number(modalPriceVal),
        amount: null,
        currency: null,
        price: touched ? null : (editingTx.price ?? null),
      };
    } else {
      if (!Number.isFinite(numAmount) || numAmount <= 0) { setEditError('Enter a valid amount'); return; }
      const resolveOverride = touched
        ? priceVal
        : (editingTx.price ?? priceVal ?? null);
      const resolved = resolveShares(editingTx.ticker, numAmount, dateToSave, resolveOverride);
      if (resolved) {
        candidate = {
          ...base,
          shares: resolved.shares,
          priceAtEntry: resolved.priceAtEntry,
          amount: null,
          currency: null,
          price: touched ? null : (editingTx.price ?? null),
        };
      } else {
        const overridePriceOut = touched
          ? (priceVal ?? null)
          : (editingTx.price ?? null);
        candidate = {
          ...base,
          shares: null,
          priceAtEntry: null,
          amount: numAmount,
          currency: displayCurrency,
          price: overridePriceOut,
        };
      }
    }
    const sanitized = sanitizeTx(candidate);
    if (!sanitized.ok) { setEditError(sanitized.error || 'Invalid transaction'); return; }
    const cleanTx = sanitized.tx;
    const moving = !!(sourcePid && targetPid && targetPid !== sourcePid && vaultRef.current);
    if (vaultRef.current) {
      if (moving && !vaultRef.current.portfolios.some((p) => p.id === targetPid)) {
        setEditError('Target portfolio was not found');
        return;
      }
      const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
      const srcP = nextVault.portfolios.find((p) => p.id === sourcePid);
      const tgtP = moving ? nextVault.portfolios.find((p) => p.id === targetPid) : srcP;
      if (!srcP || !tgtP) { setEditError('Portfolio was not found'); return; }
      const nowIso = new Date().toISOString();
      if (moving) {
        const sourceAsset = srcP.assets.find((a) => a.ticker === editingTx.ticker) || null;
        srcP.transactions = srcP.transactions.filter((t) => t.id !== editingTx.id);
        if (!srcP.transactions.some((t) => t.ticker === editingTx.ticker)) {
          srcP.assets = srcP.assets.filter((a) => a.ticker !== editingTx.ticker);
        }
        if (!tgtP.assets.some((a) => a.ticker === editingTx.ticker)) {
          const fallback = editingTx.ticker === CASH_TICKER
            ? { ticker: CASH_TICKER, name: 'Bank Account', color: '#6366f1', hidden: false }
            : { ticker: editingTx.ticker, name: editingTx.ticker, color: COLORS[0], hidden: false };
          tgtP.assets.push(sourceAsset ? { ...sourceAsset, hidden: sourceAsset.hidden === true } : fallback);
        }
        tgtP.transactions.push(cleanTx);
        const touchedP = new Set([srcP.id, tgtP.id]);
        nextVault.portfolios.forEach((p) => { if (touchedP.has(p.id)) p.updatedAt = nowIso; });
      } else {
        const idx = srcP.transactions.findIndex((t) => t.id === editingTx.id);
        if (idx < 0) { setEditError('Transaction was not found'); return; }
        srcP.transactions[idx] = cleanTx;
        srcP.updatedAt = nowIso;
      }
      const res = validateVault(nextVault);
      if (!res.ok) { setEditError(res.error || 'Invalid vault update'); return; }
      vaultRef.current = res.vault;
      // React transaction state
      if (moving) {
        if (checkedIdsRef.current.has(targetPid)) {
          setTransactions((prev) => prev.map((tx) => tx.id === editingTx.id ? { ...cleanTx, portfolioId: targetPid } : tx));
        } else {
          setTransactions((prev) => prev.filter((tx) => tx.id !== editingTx.id));
        }
        const hidden = new Set();
        res.vault.portfolios.forEach((p) => {
          if (!checkedIdsRef.current.has(p.id)) return;
          p.assets.forEach((a) => { if (a.hidden) hidden.add(a.ticker); });
        });
        setHiddenAssets(hidden);
      } else {
        setTransactions((prev) => prev.map((tx) => tx.id === editingTx.id ? { ...cleanTx, portfolioId: targetPid } : tx));
      }
      markDirty();
    } else {
      let editIdx = transactions.findIndex((tx) => tx === editingTx);
      if (editIdx < 0) editIdx = transactions.findIndex((tx) => tx.id === editingTx.id);
      const nextTxs = transactions.map((tx, i) => (i === editIdx ? cleanTx : tx));
      guestStateRef.current = { ...guestStateRef.current, transactions: nextTxs };
      armGuestWriteIfAllowed();
      setTransactions(nextTxs);
    }
    setEditError(null);
    closeModal();
  }, [editingTx, modalAmount, modalDate, modalPrice, modalShares, modalInputMode, priceTouched, modalPortfolioId, portfolioId, selectedAssets, checkedPortfolioIds, displayCurrency, resolveShares, closeModal, markDirty, transactions, armGuestWriteIfAllowed]);

  // ─── Transaction actions ───────────────────────────────────────────────────

  // Persist new transactions into vault (signed-in) or guest refs. React state is updated by caller.
  const persistAddedTransactions = useCallback((entries, targetPid = null) => {
    if (!Array.isArray(entries) || entries.length === 0) return { ok: false, error: 'No transactions' };
    const clean = [];
    for (const e of entries) {
      const r = sanitizeTx(e.tx);
      if (!r.ok) return { ok: false, error: r.error || 'Invalid transaction' };
      clean.push({ ...e, tx: r.tx });
    }
    if (vaultRef.current) {
      const pid = targetPid || activePidRef.current || portfolioId;
      if (!pid) return { ok: false, error: 'Choose a portfolio first' };
      const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
      const pf = nextVault.portfolios.find((x) => x.id === pid);
      if (!pf) return { ok: false, error: 'Portfolio was not found' };
      const nowIso = new Date().toISOString();
      const out = [];
      for (const e of clean) {
        if (!pf.assets.some((a) => a.ticker === e.tx.ticker)) {
          const fallback = e.tx.ticker === CASH_TICKER
            ? { ticker: CASH_TICKER, name: 'Bank Account', color: '#6366f1', hidden: false }
            : { ticker: e.tx.ticker, name: e.name || e.tx.ticker, color: e.color || COLORS[0], hidden: false };
          pf.assets.push(fallback);
        }
        pf.transactions.push(e.tx);
        out.push({ ...e.tx, portfolioId: pid });
      }
      pf.updatedAt = nowIso;
      const res = validateVault(nextVault);
      if (!res.ok) return { ok: false, error: res.error || 'Invalid vault update' };
      vaultRef.current = res.vault;
      markDirty();
      return { ok: true, txs: out, pid };
    }
    if (authPhaseRef.current !== 'guest') return { ok: false, error: 'Vault is locked' };
    armGuestWriteIfAllowed();
    const gs = guestStateRef.current;
    const nextAssets = { ...gs.selectedAssets };
    const out = [];
    for (const e of clean) {
      if (!nextAssets[e.tx.ticker]) {
        nextAssets[e.tx.ticker] = e.tx.ticker === CASH_TICKER
          ? { name: 'Bank Account', color: '#6366f1' }
          : { name: e.name || e.tx.ticker, color: e.color || COLORS[0] };
      }
      out.push(e.tx);
    }
    guestStateRef.current = {
      ...gs,
      transactions: [...gs.transactions, ...out],
      selectedAssets: nextAssets,
    };
    return { ok: true, txs: out, pid: null };
  }, [activePidRef, portfolioId, markDirty, armGuestWriteIfAllowed]);

  const addBuy = useCallback((symbol, name) => {
    const ticker = symbol.toUpperCase();
    const color = selectedAssets[ticker]?.color || COLORS[colorIdx.current % COLORS.length];
    const validAmount = (typeof modalAmount === 'number' && !isNaN(modalAmount) && isFinite(modalAmount) && modalAmount > 0)
      ? modalAmount : DEFAULT_AMOUNT;
    let rawTx;
    const sharesNum = Number(modalShares);
    const priceToSave = modalPrice ?? null;
    if (modalInputMode === 'shares') {
      if (modalShares === '' || modalShares == null || !Number.isFinite(sharesNum) || sharesNum <= 0) {
        setEditError('Enter a valid number of shares');
        return false;
      }
      if (priceToSave == null || priceToSave === '' || !Number.isFinite(Number(priceToSave)) || Number(priceToSave) < 0) {
        setEditError('Enter a valid price');
        return false;
      }
      rawTx = { id: genId(), ticker, type: 'buy', shares: sharesNum, priceAtEntry: Number(priceToSave), date: modalDate };
    } else {
      const priceOverride = priceTouched ? priceToSave : null;
      const resolved = resolveShares(ticker, validAmount, modalDate, priceOverride);
      rawTx = resolved
        ? { id: genId(), ticker, type: 'buy', shares: resolved.shares, priceAtEntry: resolved.priceAtEntry, date: modalDate }
        : { id: genId(), ticker, type: 'buy', amount: validAmount, date: modalDate, currency: displayCurrency };
      if (priceOverride != null && !resolved) rawTx.price = priceOverride;
    }
    const res = persistAddedTransactions([{ ticker, name, color, tx: rawTx }], modalPortfolioId || portfolioId);
    if (!res.ok) { setEditError(res.error || 'Could not add transaction'); return false; }
    if (!selectedAssets[ticker]) {
      colorIdx.current++;
      setSelectedAssets((prev) => ({ ...prev, [ticker]: { name, color } }));
    }
    setEditError(null);
    setTransactions((prev) => [...prev, res.txs[0]]);
    return true;
  }, [modalAmount, modalDate, modalPrice, priceTouched, modalShares, modalInputMode, selectedAssets, displayCurrency, resolveShares, portfolioId, modalPortfolioId, persistAddedTransactions]);

  const addSell = useCallback((ticker) => {
    const validAmount = (typeof modalAmount === 'number' && !isNaN(modalAmount) && isFinite(modalAmount) && modalAmount > 0)
      ? modalAmount : DEFAULT_AMOUNT;
    let rawTx;
    const sharesNum = Number(modalShares);
    const priceToSave = modalPrice ?? null;
    if (modalInputMode === 'shares') {
      if (modalShares === '' || modalShares == null || !Number.isFinite(sharesNum) || sharesNum <= 0) {
        setEditError('Enter a valid number of shares');
        return false;
      }
      if (priceToSave == null || priceToSave === '' || !Number.isFinite(Number(priceToSave)) || Number(priceToSave) < 0) {
        setEditError('Enter a valid price');
        return false;
      }
      rawTx = { id: genId(), ticker, type: 'sell', shares: sharesNum, priceAtEntry: Number(priceToSave), date: modalDate };
    } else {
      const priceOverride = priceTouched ? priceToSave : null;
      const resolved = resolveShares(ticker, validAmount, modalDate, priceOverride);
      rawTx = resolved
        ? { id: genId(), ticker, type: 'sell', shares: resolved.shares, priceAtEntry: resolved.priceAtEntry, date: modalDate }
        : { id: genId(), ticker, type: 'sell', amount: validAmount, date: modalDate, currency: displayCurrency };
      if (priceOverride != null && !resolved) rawTx.price = priceOverride;
    }
    const res = persistAddedTransactions([{ ticker, name: selectedAssets[ticker]?.name || ticker, color: selectedAssets[ticker]?.color || COLORS[0], tx: rawTx }], modalPortfolioId || portfolioId);
    if (!res.ok) { setEditError(res.error || 'Could not add transaction'); return false; }
    setEditError(null);
    setTransactions((prev) => [...prev, res.txs[0]]);
    return true;
  }, [modalAmount, modalDate, modalPrice, priceTouched, modalShares, modalInputMode, displayCurrency, resolveShares, portfolioId, modalPortfolioId, selectedAssets, persistAddedTransactions]);

  const addCashTx = useCallback((type) => {
    const validAmount = (typeof modalAmount === 'number' && !isNaN(modalAmount) && isFinite(modalAmount) && modalAmount > 0)
      ? modalAmount : DEFAULT_AMOUNT;
    const rawTx = { id: genId(), ticker: CASH_TICKER, type, amount: validAmount, date: modalDate, currency: displayCurrency };
    const res = persistAddedTransactions([{ ticker: CASH_TICKER, name: 'Bank Account', color: '#6366f1', tx: rawTx }], modalPortfolioId || portfolioId);
    if (!res.ok) { setUiNotice(res.error || 'Could not add transaction'); return; }
    if (!selectedAssets[CASH_TICKER]) setSelectedAssets((prev) => ({ ...prev, [CASH_TICKER]: { name: 'Bank Account', color: '#6366f1' } }));
    setTransactions((prev) => [...prev, res.txs[0]]);
  }, [modalAmount, modalDate, selectedAssets, displayCurrency, portfolioId, modalPortfolioId, persistAddedTransactions]);

  // ─── Quick Add (AI)

  const handleQuickAdd = useCallback(async () => {
    const epoch = epochRef.current;
    if (!supabase) {
      // Fallback to local parser if Supabase not configured
      const parsed = parseNaturalTx(quickAddText);
      if (!parsed || !parsed.asset) {
        setQuickAddStatus('error:Could not understand. Try: "bought google 1/1/2025 $1000"');
        setTimeout(() => setQuickAddStatus(null), 3000);
        return;
      }
      setQuickAddStatus('processing');
      try {
        // Handle bank transactions directly
        if (parsed.asset === '_BANK') {
          const resolved = { ticker: CASH_TICKER, name: 'Bank Account', type: parsed.type, amount: parsed.amount || DEFAULT_AMOUNT, date: parsed.date || TODAY, currency: displayCurrency };
          if (quickAddVerify) {
            setQuickAddPreview(resolved);
            setQuickAddStatus(null);
          } else {
            const color = selectedAssets[CASH_TICKER]?.color || COLORS[colorIdx.current % COLORS.length];
            if (!selectedAssets[CASH_TICKER]) {
              colorIdx.current++;
              setSelectedAssets((prev) => ({ ...prev, [CASH_TICKER]: { name: 'Bank Account', color } }));
            }
            const tx = { id: genId(), ...resolved };
            const pr = persistAddedTransactions([{ ticker: CASH_TICKER, name: 'Bank Account', color, tx }], modalPortfolioId || portfolioId);
            if (!pr.ok) { setQuickAddStatus('error:' + (pr.error || 'Invalid transaction')); setTimeout(() => setQuickAddStatus(null), 3000); return; }
            setTransactions((prev) => [...prev, pr.txs[0]]);
            setQuickAddText('');
            setQuickAddStatus(null);
          }
          return;
        }
        const query = parsed.asset.toLowerCase();
        let ticker = null;
        let matchName = null;
        const upperQuery = parsed.asset.toUpperCase();
        if (selectedAssets[upperQuery]) {
          ticker = upperQuery;
          matchName = selectedAssets[upperQuery].name;
        }
        if (!ticker) {
          for (const [t, a] of Object.entries(selectedAssets)) {
            if (a.name.toLowerCase().includes(query) || t.toLowerCase().includes(query)) {
              ticker = t;
              matchName = a.name;
              break;
            }
          }
        }
        if (!ticker) {
          const results = await searchTickers(parsed.asset);
          if (epoch !== epochRef.current) return;
          if (results.length === 0) {
            setQuickAddStatus(`error:No asset found for "${parsed.asset}"`);
            setTimeout(() => setQuickAddStatus(null), 3000);
            return;
          }
          ticker = results[0].symbol.toUpperCase();
          matchName = results[0].name;
        }
        let txAmount = parsed.amount || DEFAULT_AMOUNT;
        if ((parsed.sellAll || parsed.sellFraction) && parsed.type === 'sell') {
          const txDate = parsed.date || TODAY;
          const entry = chartData.findLast((p) => p.date <= txDate);
          const available = entry?.[ticker] ?? 0;
          if (available > 0) txAmount = parsed.sellFraction ? Math.round(available * parsed.sellFraction) : available;
        }
        const txDate = parsed.date || TODAY;
        const sharesResolved = resolveShares(ticker, txAmount, txDate);
        const resolved = sharesResolved
          ? { ticker, name: matchName, type: parsed.type, shares: sharesResolved.shares, priceAtEntry: sharesResolved.priceAtEntry, date: txDate }
          : { ticker, name: matchName, type: parsed.type, amount: txAmount, date: txDate, currency: displayCurrency };
        if (quickAddVerify) {
          setQuickAddPreview(resolved);
          setQuickAddStatus(null);
        } else {
          const color = selectedAssets[ticker]?.color || COLORS[colorIdx.current % COLORS.length];
          if (!selectedAssets[ticker]) {
            colorIdx.current++;
            setSelectedAssets((prev) => ({ ...prev, [ticker]: { name: matchName, color } }));
          }
          const tx = { id: genId(), ...resolved };
          const pr = persistAddedTransactions([{ ticker, name: matchName, color, tx }], modalPortfolioId || portfolioId);
          if (!pr.ok) { setQuickAddStatus('error:' + (pr.error || 'Invalid transaction')); setTimeout(() => setQuickAddStatus(null), 3000); return; }
          setTransactions((prev) => [...prev, pr.txs[0]]);
          setQuickAddText('');
          setQuickAddStatus(null);
        }
      } catch {
        setQuickAddStatus('error:Search failed. Please try again.');
        setTimeout(() => setQuickAddStatus(null), 3000);
      }
      return;
    }

    // AI-powered parsing via Edge Function
    setQuickAddStatus('processing');
    try {
      // Build portfolio context with current values
      const lastPoint = chartData[chartData.length - 1];
      const portfolio = {};
      for (const [ticker, asset] of Object.entries(selectedAssets)) {
        portfolio[ticker] = {
          name: asset.name,
          currentValue: lastPoint?.[ticker] ?? 0,
        };
      }

      const data = await invokeAi('parse-transaction', {
        prompt: quickAddText,
        currentDate: TODAY,
        portfolio,
      });
      if (epoch !== epochRef.current) return;

      if (data.error) throw new Error(data.error);

      const parsed = data;

      // Search for ticker using the asset name from AI
      let ticker = null;
      let matchName = null;
      const query = parsed.asset.toLowerCase();

      // Check if it's already in portfolio
      const upperQuery = parsed.asset.toUpperCase();
      if (selectedAssets[upperQuery]) {
        ticker = upperQuery;
        matchName = selectedAssets[upperQuery].name;
      }

      // Name substring match
      if (!ticker) {
        for (const [t, a] of Object.entries(selectedAssets)) {
          if (a.name.toLowerCase().includes(query) || t.toLowerCase().includes(query)) {
            ticker = t;
            matchName = a.name;
            break;
          }
        }
      }

      // Fall back to Yahoo search
      if (!ticker) {
        const results = await searchTickers(parsed.asset);
        if (epoch !== epochRef.current) return;
        if (results.length === 0) {
          setQuickAddStatus(`error:No asset found for "${parsed.asset}"`);
          setTimeout(() => setQuickAddStatus(null), 3000);
          return;
        }
        ticker = results[0].symbol.toUpperCase();
        matchName = results[0].name;
      }

      // Calculate amount based on AI parsing
      let txAmount = parsed.amount || DEFAULT_AMOUNT;
      if ((parsed.sellAll || parsed.fraction) && parsed.type === 'sell') {
        const txDate = parsed.date || TODAY;
        const entry = chartData.findLast((p) => p.date <= txDate);
        const available = entry?.[ticker] ?? 0;
        if (available <= 0) {
          setQuickAddStatus(`error:You don't have any ${matchName} to sell`);
          setTimeout(() => setQuickAddStatus(null), 3000);
          return;
        }
        txAmount = parsed.fraction ? Math.round(available * parsed.fraction) : available;
      }

      // Validate sell amount if it's a regular sell (not fraction/all)
      if (parsed.type === 'sell' && !parsed.sellAll && !parsed.fraction && parsed.amount) {
        const txDate = parsed.date || TODAY;
        const entry = chartData.findLast((p) => p.date <= txDate);
        const available = entry?.[ticker] ?? 0;
        if (available <= 0) {
          setQuickAddStatus(`error:You don't have any ${matchName} to sell`);
          setTimeout(() => setQuickAddStatus(null), 3000);
          return;
        }
      }

      const txDate = parsed.date || TODAY;
      const sharesResolved = resolveShares(ticker, txAmount, txDate);
      const resolved = sharesResolved
        ? { ticker, name: matchName, type: parsed.type, shares: sharesResolved.shares, priceAtEntry: sharesResolved.priceAtEntry, date: txDate }
        : { ticker, name: matchName, type: parsed.type, amount: txAmount, date: txDate, currency: displayCurrency };

      if (quickAddVerify) {
        setQuickAddPreview(resolved);
        setQuickAddStatus(null);
      } else {
        const color = selectedAssets[ticker]?.color || COLORS[colorIdx.current % COLORS.length];
        if (!selectedAssets[ticker]) {
          colorIdx.current++;
          setSelectedAssets((prev) => ({ ...prev, [ticker]: { name: matchName, color } }));
        }
        const tx = { id: genId(), ...resolved };
        const pr = persistAddedTransactions([{ ticker, name: matchName, color, tx }], modalPortfolioId || portfolioId);
        if (!pr.ok) { setQuickAddStatus('error:' + (pr.error || 'Invalid transaction')); setTimeout(() => setQuickAddStatus(null), 3000); return; }
        setTransactions((prev) => [...prev, pr.txs[0]]);
        setQuickAddText('');
        setQuickAddStatus(null);
      }
    } catch (error) {
      if (epoch !== epochRef.current) return;
      console.error('AI parsing error:', error);
      setQuickAddStatus(`error:${error.message || 'Could not understand. Please try again.'}`);
      setTimeout(() => setQuickAddStatus(null), 3000);
    }
  }, [quickAddText, selectedAssets, chartData, quickAddVerify, supabase, portfolioId, modalPortfolioId, displayCurrency, resolveShares]);

  const confirmQuickAdd = useCallback(() => {
    if (!quickAddPreview) return;
    const { ticker, name, ...rest } = quickAddPreview;
    const color = selectedAssets[ticker]?.color || COLORS[colorIdx.current % COLORS.length];
    if (!selectedAssets[ticker]) {
      colorIdx.current++;
      setSelectedAssets((prev) => ({ ...prev, [ticker]: { name, color } }));
    }
    const tx = { id: genId(), ticker, ...rest };
    const pr = persistAddedTransactions([{ ticker, name, color, tx }], modalPortfolioId || portfolioId);
    if (!pr.ok) { setQuickAddStatus('error:' + (pr.error || 'Invalid transaction')); setTimeout(() => setQuickAddStatus(null), 3000); return; }
    setTransactions((prev) => [...prev, pr.txs[0]]);
    setQuickAddText('');
    setQuickAddPreview(null);
  }, [quickAddPreview, selectedAssets, portfolioId, modalPortfolioId, persistAddedTransactions]);

  // ─── Import / Export ─────────────────────────────────────────────────────

  const parseImportData = useCallback((text) => {
    const lines = text.trim().split('\n').filter((l) => l.trim());
    if (lines.length === 0) return [];
    const delimiter = lines[0].includes('\t') ? '\t' : ',';
    const header = lines[0].split(delimiter).map((h) => h.trim().toLowerCase());
    const dateIdx = header.findIndex((h) => h === 'date');
    const tickerIdx = header.findIndex((h) => ['asset', 'ticker', 'symbol'].includes(h));
    const nameIdx = header.findIndex((h) => h === 'name');
    const actionIdx = header.findIndex((h) => ['action', 'type'].includes(h));
    const amountIdx = header.findIndex((h) => ['amount', 'quantity'].includes(h));
    const priceIdx = header.findIndex((h) => h === 'price');
    const currencyIdx = header.findIndex((h) => h === 'currency');
    const sharesIdx = header.findIndex((h) => h === 'shares');
    const hasHeader = dateIdx >= 0 && tickerIdx >= 0;
    const rows = [];
    for (let i = hasHeader ? 1 : 0; i < lines.length; i++) {
      const cols = lines[i].split(delimiter).map((c) => c.trim());
      const date = cols[hasHeader ? dateIdx : 0];
      const ticker = (cols[hasHeader ? tickerIdx : 1] || '').toUpperCase();
      const name = hasHeader && nameIdx >= 0 ? cols[nameIdx] : '';
      const action = (cols[hasHeader ? actionIdx : 2] || '').toLowerCase();
      const qtyRaw = cols[hasHeader ? amountIdx : 3];
      const qty = Number(qtyRaw);
      const sharesRaw = hasHeader && sharesIdx >= 0 ? cols[sharesIdx] : '';
      const sharesNum = sharesRaw !== '' ? Number(sharesRaw) : NaN;
      const priceRaw = hasHeader && priceIdx >= 0 ? cols[priceIdx] : '';
      const priceNum = priceRaw !== '' ? Number(priceRaw) : NaN;
      const isCashAction = action === 'deposit' || action === 'withdraw';
      const amount = Number.isFinite(sharesNum) && sharesNum > 0 ? sharesNum : qty;
      if (date && (isCashAction || (ticker && (action === 'buy' || action === 'sell')))) {
        const currency = hasHeader && currencyIdx >= 0 ? cols[currencyIdx] : '';
        const row = {
          date,
          ticker: isCashAction ? CASH_TICKER : ticker,
          name: isCashAction ? 'Bank Account' : (name || ticker),
          type: action,
          amount,
          isShares: !isCashAction,
          sourceRow: i + 1,
        };
        if (currency) row.currency = currency;
        if (priceRaw !== '' && Number.isFinite(priceNum) && priceNum >= 0) row.price = priceNum;
        rows.push(row);
      }
    }
    return rows;
  }, []);

  const normalizeImportRows = useCallback((rawRows) => {
    const rows = [];
    const errors = [];
    (rawRows || []).forEach((raw, idx) => {
      const label = raw.sourceRow || idx + 1;
      if (!isPlainObj(raw)) { errors.push({ index: label, error: 'Invalid row' }); return; }
      const rawType = String(raw.type || raw.action || '').toLowerCase().trim();
      const type = rawType;
      if (!['buy', 'sell', 'deposit', 'withdraw'].includes(type)) { errors.push({ index: label, error: 'Invalid action' }); return; }
      const date = coerceLegacyDate(raw.date);
      const isCash = type === 'deposit' || type === 'withdraw';
      let amount = Number(raw.amount);
      let effectiveType = type;
      if (!Number.isFinite(amount) || amount === 0) { errors.push({ index: label, error: 'Invalid amount' }); return; }
      if (isCash && amount < 0) { amount = Math.abs(amount); effectiveType = type === 'deposit' ? 'withdraw' : 'deposit'; }
      if (amount < 0) { errors.push({ index: label, error: 'Invalid amount' }); return; }
      const pRaw = raw.price;
      const pNum = pRaw == null || pRaw === '' ? null : Number(pRaw);
      const price = pNum != null && Number.isFinite(pNum) && pNum >= 0 ? pNum : null;
      let tx;
      let ticker;
      let name;
      if (isCash) {
        ticker = CASH_TICKER;
        name = 'Bank Account';
        const currency = typeof raw.currency === 'string' && raw.currency.trim() ? raw.currency.trim() : displayCurrency;
        const cand = { id: genId(), ticker, type: effectiveType, amount, date, currency };
        if (price != null) cand.price = price;
        const sr = sanitizeTx(cand);
        if (!sr.ok) { errors.push({ index: label, error: sr.error || 'Invalid transaction' }); return; }
        tx = sr.tx;
      } else {
        ticker = String(raw.ticker || '').trim().toUpperCase();
        if (!ticker) { errors.push({ index: label, error: 'Missing ticker' }); return; }
        name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : ticker;
        let cand;
        const sharesVal = raw.isShares === true ? Number(raw.amount)
          : (raw.shares != null && raw.shares !== '' ? Number(raw.shares) : null);
        if (sharesVal != null) {
          let entryPrice = price;
          if (entryPrice == null) {
            const cached = livePriceCacheRef.current?.[ticker]?.findLast?.((p) => p.date <= date);
            entryPrice = Number.isFinite(cached?.price) && cached.price > 0 ? cached.price : 0;
          }
          cand = { id: genId(), ticker, type, shares: sharesVal, priceAtEntry: entryPrice, date };
        } else {
          const resolved = resolveShares(ticker, amount, date, price);
          if (resolved) {
            cand = { id: genId(), ticker, type, shares: resolved.shares, priceAtEntry: resolved.priceAtEntry, date };
          } else {
            cand = { id: genId(), ticker, type, amount, date, currency: displayCurrency };
            if (price != null) cand.price = price;
          }
        }
        const sr = sanitizeTx(cand);
        if (!sr.ok) { errors.push({ index: label, error: sr.error || 'Invalid transaction' }); return; }
        tx = sr.tx;
      }
      rows.push({ ticker, name, type: effectiveType, amount, date, price, currency: tx.currency || raw.currency || displayCurrency, tx, sourceRow: label });
    });
    return { rows, errors };
  }, [displayCurrency, resolveShares]);

  const parsedCsv = useMemo(() => normalizeImportRows(parseImportData(importText)), [importText, parseImportData, normalizeImportRows]);
  const parsedAi = useMemo(() => (aiImportRows ? normalizeImportRows(aiImportRows) : null), [aiImportRows, normalizeImportRows]);
  const importParsed = parsedAi ? parsedAi.rows : parsedCsv.rows;
  const importErrors = parsedAi ? parsedAi.errors : parsedCsv.errors;

  const confirmImport = useCallback(() => {
    const validRows = (aiImportRows ? parsedAi?.rows : parsedCsv.rows) || [];
    if (validRows.length === 0) {
      if (importErrors.length > 0) setUiNotice('No valid rows to import');
      return;
    }
    if (importConsolidate && aiImportRows?.length > 0) {
      const net = validRows.reduce((sum, r) => sum + (r.type === 'deposit' ? r.amount : -r.amount), 0);
      if (net === 0) {
        setUiNotice('Net amount is zero');
        return;
      }
      const depositRows = validRows.filter((r) => r.type === 'deposit');
      const withdrawRows = validRows.filter((r) => r.type === 'withdraw');
      const latestDate = validRows.reduce((d, r) => (r.date > d ? r.date : d), validRows[0].date);
      const currency = validRows[0].currency || displayCurrency;
      const type = net > 0 ? 'deposit' : 'withdraw';
      const amount = Math.abs(net);
      const cand = sanitizeTx({ id: genId(), ticker: CASH_TICKER, type, amount, date: latestDate, currency });
      if (!cand.ok) { setUiNotice(cand.error || 'Invalid transaction'); return; }
      const res = persistAddedTransactions([{ ticker: CASH_TICKER, name: 'Bank Account', color: '#6366f1', tx: cand.tx }], modalPortfolioId || portfolioId);
      if (!res.ok) { setUiNotice(res.error || 'Could not import'); return; }
      if (!selectedAssets[CASH_TICKER]) setSelectedAssets((prev) => ({ ...prev, [CASH_TICKER]: { name: 'Bank Account', color: '#6366f1' } }));
      setTransactions((prev) => [...prev, ...res.txs]);
      setImportText(''); setAiImportRows(null); setImportAiStatus(null); setImportConsolidate(false); setModalMode(null);
      return;
    }
    const entries = [];
    const newAssets = { ...selectedAssets };
    validRows.forEach((row) => {
      if (!newAssets[row.ticker]) {
        const color = row.ticker === CASH_TICKER ? '#6366f1' : COLORS[colorIdx.current % COLORS.length];
        newAssets[row.ticker] = { name: row.name, color };
        if (row.ticker !== CASH_TICKER) colorIdx.current++;
      }
      entries.push({ ticker: row.ticker, name: row.name, color: newAssets[row.ticker].color, tx: row.tx });
    });
    const res = persistAddedTransactions(entries, modalPortfolioId || portfolioId);
    if (!res.ok) { setUiNotice(res.error || 'Could not import'); return; }
    setSelectedAssets(newAssets);
    setTransactions((prev) => [...prev, ...res.txs]);
    setImportText(''); setAiImportRows(null); setImportAiStatus(null); setImportConsolidate(false); setModalMode(null);
  }, [aiImportRows, parsedAi, parsedCsv, importErrors, importConsolidate, selectedAssets, displayCurrency, persistAddedTransactions, portfolioId, modalPortfolioId, setUiNotice]);

  const exportCSV = useCallback(() => {
    const headers = 'Date,Asset,Name,Action,Quantity,Currency';
    const rows = transactions.map((tx) => {
      const isCash = tx.ticker === CASH_TICKER;
      const name = isCash ? 'Bank Account' : (selectedAssets[tx.ticker]?.name || tx.ticker).replace(/,/g, ' ');
      const ticker = isCash ? 'CASH' : tx.ticker;
      // Quantity: shares for stocks, amount for cash
      const quantity = tx.shares != null ? tx.shares : (tx.amount != null ? tx.amount : '');
      // Currency: tx.currency for cash, native asset currency for stocks
      const currency = isCash ? (tx.currency || '') : (assetCurrencies[tx.ticker] || '');
      return `${tx.date},${ticker},${name},${tx.type},${quantity},${currency}`;
    });
    const csv = [headers, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'what-i-have-transactions.csv';
    a.click();
    URL.revokeObjectURL(url);
  }, [transactions, selectedAssets, assetCurrencies]);

  const handleAiFileImport = useCallback(async (file) => {
    const epoch = epochRef.current;
    setAiImportRows(null);
    setImportAiStatus('loading');
    try {
      const isImage = file.type.startsWith('image/');
      const isPdf = file.type === 'application/pdf';

      let payload;
      if (isImage) {
        // Read image as base64
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (ev) => resolve(ev.target.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        payload = { type: 'image', content: base64, mimeType: file.type, currentDate: TODAY };
      } else if (isPdf) {
        // Send raw PDF to edge function — server handles text extraction (no browser worker needed)
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (ev) => resolve(ev.target.result.split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        payload = { type: 'pdf', content: base64, currentDate: TODAY };
      } else {
        // Fallback: read as text
        const text = await file.text();
        payload = { type: 'text', content: text, currentDate: TODAY };
      }

      if (!supabase) throw new Error('Could not parse file');
      const { data, error } = await supabase.functions.invoke('parse-statement', { body: payload });
      if (epoch !== epochRef.current) return;
      if (error) throw new Error(error.message || 'Could not parse file');
      if (!data?.transactions?.length) throw new Error('No transactions found in this file');

      setAiImportRows(data.transactions);
      setImportAiStatus(null);
    } catch (err) {
      if (epoch === epochRef.current) setImportAiStatus(`error:${err.message || 'Could not parse file'}`);
    }
  }, []);

  const handleImportFile = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isAiFile = file.type.startsWith('image/') || file.type === 'application/pdf';
    if (isAiFile) {
      handleAiFileImport(file);
      return;
    }
    // Plain text / CSV path
    setAiImportRows(null);
    setImportAiStatus(null);
    const epoch = epochRef.current;
    const reader = new FileReader();
    reader.onload = (ev) => { if (epoch === epochRef.current) setImportText(ev.target.result); };
    reader.readAsText(file);
  }, [handleAiFileImport]);

  // ─── AI Insights ───────────────────────────────────────────────────────

  const generateAIInsights = useCallback(async () => {
    if (stats.length === 0) return;
    const epoch = epochRef.current;
    
    setIsGeneratingInsights(true);
    setModalMode('insights');
    
    try {
      // Build portfolio summary for AI - exclude Total Portfolio and hidden assets
      const summary = stats
        .filter(stat => stat.ticker !== null && !hiddenAssets.has(stat.ticker) && stat.ticker !== CASH_TICKER)
        .map(stat => ({
          name: stat.name,
          ticker: stat.ticker,
          currentValue: stat.finalValue,
          totalReturn: stat.finalValue + stat.totalWithdrawals - stat.totalDeposits,
          totalReturnPct: stat.totalDeposits > 0 ? ((stat.finalValue + stat.totalWithdrawals - stat.totalDeposits) / stat.totalDeposits * 100) : 0,
          annualizedReturn: stat.annualizedReturn * 100, // Convert to percentage
          maxDrawdown: stat.maxDrawdown,
        }));

      // Compute visible-only totals matching the Overview panel
      const visTxs = transactions.filter(tx => !hiddenAssets.has(tx.ticker));
      const lastPoint = chartData[chartData.length - 1];
      const visibleStockTickers = [...new Set(visTxs.filter(tx => tx.ticker !== CASH_TICKER).map(tx => tx.ticker))];
      // Compute amounts: for shares-based txs, use shares * priceAtEntry; for others, use amount
      const getTxAmt = (tx) => (tx.shares != null && tx.priceAtEntry != null) ? tx.shares * tx.priceAtEntry : (tx.amount || 0);
      const stockBuys = visTxs.reduce((s, tx) => s + (tx.type === 'buy' ? getTxAmt(tx) : 0), 0);
      const stockSells = visTxs.reduce((s, tx) => s + (tx.type === 'sell' ? getTxAmt(tx) : 0), 0);
      const stockValue = visibleStockTickers.reduce((s, t) => s + (lastPoint?.[t] ?? 0), 0);
      const stockReturn = stockValue + stockSells - stockBuys;
      const bankDeposited = visTxs.reduce((s, tx) => s + (tx.type === 'deposit' ? getTxAmt(tx) : 0), 0);
      const bankWithdrawn = visTxs.reduce((s, tx) => s + (tx.type === 'withdraw' ? getTxAmt(tx) : 0), 0);
      const bankBalance = bankDeposited - bankWithdrawn;
      const netWorth = stockValue + bankBalance;

      const requestBody = { 
        summary,
        netWorth,
        stockValue,
        stockInvested: stockBuys,
        stockSold: stockSells,
        stockReturn,
        bankBalance,
        bankDeposited,
        bankWithdrawn,
      };

      const data = await invokeAi('generate-insights', requestBody);
      if (epoch !== epochRef.current) return;

      if (data?.insights) {
        setAiInsights(data.insights);
      } else {
        setAiInsights("Unable to generate insights at this time.");
      }
    } catch (error) {
      if (epoch !== epochRef.current) return;
      console.error('Failed to generate insights:', error);
      setAiInsights("Unable to generate insights at this time. Please try again later.");
    } finally {
      if (epoch === epochRef.current) setIsGeneratingInsights(false);
    }
  }, [stats, chartData, transactions, hiddenAssets]);

  const clearPendingUndoState = useCallback(() => {
    clearTimeout(undoTimerRef.current); undoTimerRef.current = null;
    undoPendingRef.current = false;
    deletedTxRef.current = null;
    setUndoPending(false); setDeletedTx(null); setUndoTimer(null);
  }, []);

  const commitPendingGuestDelete = useCallback(() => {
    clearPendingUndoState();
    if (authPhaseRef.current === 'guest' && guestHydratedRef.current && !guestStoreDamagedRef.current) {
      persistGuestDocumentNow({}, { mergeUndo: false });
    }
  }, [clearPendingUndoState, persistGuestDocumentNow]);

  const removeTx = useCallback((txOrId) => {
    // Second delete commits the previous pending deletion first.
    if (undoPendingRef.current) {
      if (vaultRef.current) commitPendingDeleteToVault({ save: true });
      else commitPendingGuestDelete();
    }
    const txToDeleteRaw = typeof txOrId === 'object' && txOrId !== null
      ? (transactions.find((tx) => tx === txOrId) || transactions.find((tx) => tx.id === txOrId.id))
      : transactions.find((tx) => tx.id === txOrId);
    if (!txToDeleteRaw) return;
    const isGuestTx = authPhaseRef.current === 'guest' && !vaultRef.current;
    const txToDelete = isGuestTx
      ? { ...txToDeleteRaw, id: guestCanonicalTxId(txToDeleteRaw.id, transactions.filter((t) => t !== txToDeleteRaw)) }
      : txToDeleteRaw;
    const next = transactions.filter((tx) => tx !== txToDeleteRaw);
    const tickerWillBeRemoved = !next.some((tx) => tx.ticker === txToDelete.ticker);
    const deletedAsset = tickerWillBeRemoved && selectedAssets[txToDelete.ticker]
      ? { [txToDelete.ticker]: selectedAssets[txToDelete.ticker] } : null;
    const portfolioForTx = txToDelete.portfolioId || activePidRef.current || portfolioId;
    if (isGuestTx) {
      armGuestWriteIfAllowed();
      const gs = guestStateRef.current;
      const nextAssets = { ...gs.selectedAssets };
      if (tickerWillBeRemoved) delete nextAssets[txToDelete.ticker];
      guestStateRef.current = {
        ...gs,
        transactions: gs.transactions.filter((t) => t !== txToDeleteRaw),
        selectedAssets: nextAssets,
      };
    }
    setTransactions(next);
    if (tickerWillBeRemoved) {
      setSelectedAssets((sa) => { const out = { ...sa }; delete out[txToDelete.ticker]; return out; });
      delete fetchedRangesRef.current[txToDelete.ticker];
    }
    const pending = { tx: txToDelete, asset: deletedAsset, portfolioId: portfolioForTx };
    deletedTxRef.current = pending;
    setDeletedTx(pending);
    undoPendingRef.current = true;
    setUndoPending(true);
    clearTimeout(undoTimerRef.current);
    const timer = setTimeout(() => {
      undoTimerRef.current = null;
      if (!deletedTxRef.current) return;
      if (vaultRef.current) {
        commitPendingDeleteToVault({ save: true });
      } else {
        commitPendingGuestDelete();
      }
    }, UNDO_DELAY_MS);
    undoTimerRef.current = timer;
    setUndoTimer(timer);
  }, [transactions, selectedAssets, portfolioId, commitPendingDeleteToVault, commitPendingGuestDelete, armGuestWriteIfAllowed]);

  const undoDelete = useCallback(() => {
    const currentDeleted = deletedTxRef.current || deletedTx;
    if (!currentDeleted) return;
    clearPendingUndoState();
    if (authPhaseRef.current === 'guest' && !vaultRef.current) {
      const gs = guestStateRef.current;
      const restoredTx = currentDeleted.tx;
      const nextAssets = currentDeleted.asset ? { ...gs.selectedAssets, ...currentDeleted.asset } : gs.selectedAssets;
      guestStateRef.current = { ...gs, transactions: gs.transactions.some((t) => t.id === restoredTx.id) ? gs.transactions : [...gs.transactions, restoredTx], selectedAssets: nextAssets };
      if (guestHydratedRef.current && !guestStoreDamagedRef.current) persistGuestDocumentNow({}, { mergeUndo: false });
    }
    setTransactions((txs) => (txs.some((t) => t.id === currentDeleted.tx.id) ? txs : [...txs, currentDeleted.tx]));
    if (currentDeleted.asset) setSelectedAssets((assets) => ({ ...assets, ...currentDeleted.asset }));
  }, [deletedTx, clearPendingUndoState, persistGuestDocumentNow]);

  const toggleHideAsset = useCallback((ticker) => {
    const nowHidden = !hiddenAssets.has(ticker);
    if (vaultRef.current) {
      const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
      const nowIso = new Date().toISOString();
      for (const p of nextVault.portfolios) {
        if (!checkedIdsRef.current.has(p.id)) continue;
        let asset = p.assets.find((a) => a.ticker === ticker);
        if (!asset) {
          const sa = selectedAssets[ticker];
          asset = {
            ticker,
            name: sa?.name || (ticker === CASH_TICKER ? 'Bank Account' : ticker),
            color: sa?.color || (ticker === CASH_TICKER ? '#6366f1' : COLORS[0]),
            hidden: false,
          };
          p.assets.push(asset);
        }
        asset.hidden = nowHidden;
        p.updatedAt = nowIso;
      }
      const res = validateVault(nextVault);
      if (!res.ok) { setUiNotice(res.error || 'Could not update hidden asset'); return; }
      vaultRef.current = res.vault;
      markDirty();
    } else if (authPhaseRef.current === 'guest') {
      armGuestWriteIfAllowed();
      const gs = guestStateRef.current;
      const nextHidden = new Set(gs.hiddenAssets);
      if (nowHidden) nextHidden.add(ticker); else nextHidden.delete(ticker);
      let nextAssets = gs.selectedAssets;
      if (nowHidden && !nextAssets[ticker]) {
        nextAssets = { ...nextAssets, [ticker]: selectedAssets[ticker] || { name: ticker === CASH_TICKER ? 'Bank Account' : ticker, color: ticker === CASH_TICKER ? '#6366f1' : COLORS[0] } };
        setSelectedAssets(nextAssets);
      }
      guestStateRef.current = { ...gs, hiddenAssets: nextHidden, selectedAssets: nextAssets };
    }
    setHiddenAssets((prev) => {
      const next = new Set(prev);
      if (nowHidden) next.add(ticker); else next.delete(ticker);
      return next;
    });
  }, [hiddenAssets, selectedAssets, markDirty, armGuestWriteIfAllowed, setUiNotice]);

  // ─── Persistence / sync lifecycle / boot ─────────────────────────────────

  const applyCheckedAndRender = useCallback((checkedList, activePid, { savePrefs = true } = {}) => {
    let checked = [...new Set(checkedList)];
    const vps = vaultRef.current?.portfolios || [];
    checked = checked.filter((id) => vps.some((p) => p.id === id));
    if (checked.length === 0 && vps[0]) checked = [vps[0].id];
    let active = activePid && checked.includes(activePid) ? activePid : (checked[0] || null);
    checkedIdsRef.current = new Set(checked);
    activePidRef.current = active;
    setCheckedPortfolioIds(new Set(checked));
    setPortfolioId(active);
    if (vaultRef.current) hydrateFromVaultDoc(vaultRef.current, checked, active);
    if (savePrefs) {
      uiPrefsRef.current = { ...uiPrefsRef.current, checkedPortfolioIds: checked, activePortfolioId: active };
      if (userIdRef.current) writeUiPrefs(userIdRef.current, uiPrefsRef.current);
    }
    return { checked, active };
  }, [hydrateFromVaultDoc]);

  const switchPortfolio = useCallback((pid) => {
    if (!vaultRef.current) return;
    if (pendingSnapshotRef.current && !dirtyRef.current) { /* keep */ }
    if (undoPendingRef.current) commitPendingDeleteToVault({ save: true });
    applyCheckedAndRender([pid], pid);
    setPortfolioSwitcherOpen(false);
  }, [applyCheckedAndRender, commitPendingDeleteToVault]);

  const validatePortfolioNameInput = useCallback((rawName, excludeId = null) => {
    const name = String(rawName || '').trim();
    const count = Array.from(name).length;
    if (count < 1) return { ok: false, error: 'Enter a portfolio name' };
    if (count > 100) return { ok: false, error: 'Portfolio name must be 100 characters or fewer' };
    const vps = vaultRef.current?.portfolios || [];
    if (vps.some((p) => p.id !== excludeId && p.name === name)) return { ok: false, error: 'A portfolio with that name already exists' };
    return { ok: true, name };
  }, []);

  const handleCreatePortfolio = useCallback((name) => {
    if (!vaultRef.current) return;
    const v = validatePortfolioNameInput(name);
    if (!v.ok) { setUiNotice(v.error); return; }
    const nowIso = new Date().toISOString();
    const newP = { id: genId(), name: v.name, createdAt: nowIso, updatedAt: nowIso, assets: [], transactions: [] };
    const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
    nextVault.portfolios.push(newP);
    const res = validateVault(nextVault);
    if (!res.ok) { setUiNotice(res.error || 'Could not create portfolio'); return; }
    vaultRef.current = res.vault;
    if (undoPendingRef.current) commitPendingDeleteToVault({ save: false });
    markDirty();
    applyCheckedAndRender([newP.id], newP.id);
    setNewPortfolioName('');
    setPortfolioSwitcherOpen(false);
  }, [validatePortfolioNameInput, markDirty, applyCheckedAndRender, commitPendingDeleteToVault, setUiNotice]);

  const togglePortfolioCheck = useCallback((pid) => {
    if (!vaultRef.current) return;
    if (undoPendingRef.current) commitPendingDeleteToVault({ save: true });
    const current = new Set(checkedIdsRef.current);
    if (current.has(pid)) {
      if (current.size === 1) return; // can't uncheck all
      current.delete(pid);
    } else {
      current.add(pid);
    }
    applyCheckedAndRender([...current], checkedIdsRef.current.has(pid) ? activePidRef.current : pid);
  }, [applyCheckedAndRender, commitPendingDeleteToVault]);

  const handleDeletePortfolio = useCallback((pid) => {
    if (!vaultRef.current || (vaultRef.current.portfolios?.length || 0) <= 1) return;
    if (undoPendingRef.current) commitPendingDeleteToVault({ save: true });
    const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
    if (!nextVault.portfolios.some((p) => p.id === pid)) return;
    nextVault.portfolios = nextVault.portfolios.filter((p) => p.id !== pid);
    const res = validateVault(nextVault);
    if (!res.ok) { setUiNotice(res.error || 'Could not delete portfolio'); return; }
    vaultRef.current = res.vault;
    markDirty();
    let checked = [...checkedIdsRef.current].filter((id) => id !== pid);
    let active = activePidRef.current === pid ? (checked[0] || null) : activePidRef.current;
    applyCheckedAndRender(checked, active);
  }, [commitPendingDeleteToVault, applyCheckedAndRender, markDirty, setUiNotice]);

  const handleRenamePortfolio = useCallback((pid, name) => {
    if (!vaultRef.current) return;
    const v = validatePortfolioNameInput(name, pid);
    if (!v.ok) { setUiNotice(v.error); return; }
    const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
    const target = nextVault.portfolios.find((p) => p.id === pid);
    if (!target) return;
    target.name = v.name;
    target.updatedAt = new Date().toISOString();
    const res = validateVault(nextVault);
    if (!res.ok) { setUiNotice(res.error || 'Could not rename portfolio'); return; }
    vaultRef.current = res.vault;
    markDirty();
    hydrateFromVaultDoc(res.vault, [...checkedIdsRef.current], activePidRef.current);
    setRenamingPortfolioId(null);
    setRenamingPortfolioName('');
    setUiNotice(null);
  }, [validatePortfolioNameInput, markDirty, hydrateFromVaultDoc, setUiNotice]);

  // ─── Auto-fetch prices ──────────────────────────────────────────

  useEffect(() => {
    if (transactions.length === 0) return;
    if (authPhase === 'checking') return;
    const hydrationOwner = authPhase === 'guest' ? 'guest' : user?.id;
    if (hydratingUserRef.current !== hydrationOwner) return;
    const epoch = epochRef.current;

    // Global start = oldest transaction date across ALL tickers
    const allTickers = [...new Set(transactions.map((tx) => tx.ticker))];
    const tickers = allTickers.filter((t) => t !== CASH_TICKER);
    const hasCash = allTickers.includes(CASH_TICKER);
    const globalStart = transactions.reduce(
      (min, tx) => (tx.date < min ? tx.date : min), transactions[0].date,
    );
    // Pad start by 30 days so chart shows context before first transaction
    const padded = new Date(globalStart);
    padded.setDate(padded.getDate() - 30);
    const fetchStart = padded.toISOString().split('T')[0];

    const dateRanges = {};
    tickers.forEach((t) => {
      dateRanges[t] = { startDate: fetchStart, endDate: TODAY };
    });

    // Only refetch if a ticker is new or the global start moved earlier
    const fetched = fetchedRangesRef.current;
    const needsFetch = tickers.some((t) => !fetched[t] || fetched[t] > globalStart);
    // Also need to run if cash was added but not yet in the price cache
    const needsCash = hasCash && !fetched[CASH_TICKER];
    if (!needsFetch && !needsCash) return;

    let cancelled = false;
    const debounce = setTimeout(async () => {
      if (epoch !== epochRef.current) return;
      setIsSimulating(true);
      setFetchError(null);
      try {
        const result = needsFetch && tickers.length > 0 ? await fetchPrices(dateRanges) : { prices: {}, currencies: {} };
        if (epoch !== epochRef.current) return;
        const prices = result.prices;
        if (!cancelled) {
          // Update asset currencies from API metadata
          if (Object.keys(result.currencies).length > 0) {
            setAssetCurrencies((prev) => ({ ...prev, ...result.currencies }));
          }
          tickers.forEach((t) => {
            if (prices[t]?.length > 0) fetched[t] = globalStart;
          });
          // Generate synthetic _CASH price data at $1 for every day so the time axis stays linear
          if (hasCash) {
            const cashEntries = [];
            const startD = new Date(fetchStart);
            const endD = new Date(TODAY);
            for (let d = new Date(startD); d <= endD; d.setDate(d.getDate() + 1)) {
              cashEntries.push({ date: d.toISOString().split('T')[0], price: 1 });
            }
            prices[CASH_TICKER] = cashEntries;
            fetched[CASH_TICKER] = globalStart;
          }
          setPriceCache((prev) => {
            const next = {};
            allTickers.forEach((t) => {
              next[t] = (prices[t]?.length > 0) ? prices[t] : (prev?.[t] || []);
            });
            return next;
          });
          // Always fetch exchange rates — needed for currency switching (bank + stocks)
          try {
            const rates = await fetchExchangeRates(fetchStart, TODAY);
            if (!cancelled && epoch === epochRef.current && rates.length > 0) setExchangeRates(rates);
          } catch { /* exchange rate fetch is best-effort */ }
        }
      } catch {
        if (!cancelled && epoch === epochRef.current) setFetchError('Failed to fetch market data.');
      } finally {
        if (!cancelled && epoch === epochRef.current) setIsSimulating(false);
      }
    }, 500);

    return () => { cancelled = true; clearTimeout(debounce); };
  }, [transactions, authPhase, user?.id]);

  // ─── Merge live quotes into price cache ─────────────────────────────────────

  const livePriceCache = useMemo(() => {
    if (!priceCache) return null;
    const merged = {};
    for (const [ticker, prices] of Object.entries(priceCache)) {
      const liveQ = liveQuotes[ticker];
      if (!liveQ || !prices?.length) {
        merged[ticker] = prices;
        continue;
      }
      const last = prices[prices.length - 1];
      if (last.date < liveQ.date) {
        merged[ticker] = [...prices, { date: liveQ.date, price: liveQ.price }];
      } else if (last.date === liveQ.date) {
        merged[ticker] = [...prices.slice(0, -1), { date: liveQ.date, price: liveQ.price }];
      } else {
        merged[ticker] = prices;
      }
    }
    return merged;
  }, [priceCache, liveQuotes]);
  livePriceCacheRef.current = livePriceCache;
  // ─── Backfill missing priceAtEntry for imported shares-based transactions ─
  useEffect(() => {
    if (!livePriceCache) return;
    const resolveBackfillPrice = (ticker, date) => {
      if (ticker === CASH_TICKER) return null;
      const prices = livePriceCache[ticker];
      if (!prices?.length) return null;
      const entry = prices.findLast((p) => p.date <= date);
      if (!entry || !Number.isFinite(entry.price) || entry.price <= 0) return null;
      return entry.price;
    };
    if (vaultRef.current) {
      const nextVault = JSON.parse(JSON.stringify(vaultRef.current));
      const nowIso = new Date().toISOString();
      const patchById = new Map();
      let changed = false;
      for (const p of nextVault.portfolios) {
        let pChanged = false;
        for (const tx of p.transactions || []) {
          if (!tx || tx.shares == null || tx.priceAtEntry !== 0) continue;
          const price = resolveBackfillPrice(tx.ticker, tx.date);
          if (price == null) continue;
          tx.priceAtEntry = price;
          patchById.set(tx.id, price);
          pChanged = true;
          changed = true;
        }
        if (pChanged) p.updatedAt = nowIso;
      }
      if (!changed) return;
      const res = validateVault(nextVault);
      if (!res.ok) return;
      vaultRef.current = res.vault;
      const nextTxs = transactions.map((tx) => {
        if (!patchById.has(tx.id) || tx.ticker === CASH_TICKER || tx.shares == null || tx.priceAtEntry !== 0) return tx;
        return { ...tx, priceAtEntry: patchById.get(tx.id) };
      });
      if (nextTxs.some((tx, i) => tx !== transactions[i])) setTransactions(nextTxs);
      dirtyRef.current = true;
      unsentRef.current = true;
      editSeqRef.current += 1;
      if (!inFlightRef.current && !overlayRef.current) scheduleSaveRef.current?.();
      return;
    }
    if (authPhaseRef.current !== 'guest') return;
    const nextTxs = transactions.map((tx) => {
      if (!isPlainObj(tx) || tx.shares == null || tx.priceAtEntry !== 0) return tx;
      if (!sanitizeTx(tx).ok) return tx;
      const price = resolveBackfillPrice(tx.ticker, tx.date);
      if (price == null) return tx;
      return { ...tx, priceAtEntry: price };
    });
    if (nextTxs.every((tx, i) => tx === transactions[i])) return;
    setTransactions(nextTxs);
  }, [livePriceCache, transactions]);

  // ─── Recompute chart

  useEffect(() => {
    if (!livePriceCache || visibleTransactions.length === 0) {
      setChartData([]);
      setStats([]);
      return;
    }

    const activeTx = visibleTransactions.filter((tx) => livePriceCache[tx.ticker]?.length > 0);
    if (activeTx.length === 0) { setChartData([]); setStats([]); return; }

    const data = simulate(livePriceCache, activeTx);
    setChartData(data);

    // Compute stats for visible transactions (for correct Combined total)
    const tickers = [...new Set(activeTx.map((tx) => tx.ticker))];
    const names = Object.fromEntries(
      Object.entries(selectedAssets).map(([t, a]) => [t, a.name]),
    );
    const colors = Object.fromEntries(
      Object.entries(selectedAssets).map(([t, a]) => [t, a.color]),
    );
    const visibleStats = computeStats(data, tickers, activeTx, names, colors);

    // Also compute stats for hidden assets to show in Stats section
    const hiddenTx = transactions.filter((tx) => hiddenAssets.has(tx.ticker) && livePriceCache[tx.ticker]?.length > 0);
    if (hiddenTx.length > 0) {
      const hiddenData = simulate(livePriceCache, hiddenTx);
      const hiddenTickers = [...new Set(hiddenTx.map((tx) => tx.ticker))];
      const hiddenStats = computeStats(hiddenData, hiddenTickers, hiddenTx, names, colors).filter((s) => !s.isPortfolio);
      setStats([...visibleStats, ...hiddenStats]);
    } else {
      setStats(visibleStats);
    }
  }, [livePriceCache, visibleTransactions, transactions, selectedAssets, hiddenAssets]);

  // ─── Currency conversion layer ────────────────────────────────────────────

  // Determine the bank account's native currency
  const bankCurrency = useMemo(() => {
    // Use explicit currency from bank transactions if available
    const cashTxs = transactions.filter(tx => tx.ticker === CASH_TICKER && tx.currency);
    if (cashTxs.length > 0) return cashTxs[cashTxs.length - 1].currency;
    // Infer from the most common asset currency (user's likely home currency)
    const currencies = Object.values(assetCurrencies);
    if (currencies.length === 0) return displayCurrency;
    const counts = {};
    currencies.forEach(c => { counts[c] = (counts[c] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  }, [transactions, assetCurrencies, displayCurrency]);

  // Helper: get the exchange rate multiplier for converting a native currency to display currency on a given date
  const getConversionRate = useCallback((nativeCurrency, date) => {
    if (!nativeCurrency || nativeCurrency === displayCurrency) return 1;
    // Find closest rate (forward-fill)
    let rate = null;
    for (const entry of exchangeRates) {
      if (entry.date <= date) rate = entry.rate;
      else break;
    }
    if (rate == null) return 1; // no rate available, show unconverted
    // EURUSD rate = how many USD per 1 EUR
    if (nativeCurrency === 'EUR' && displayCurrency === 'USD') return rate;
    if (nativeCurrency === 'USD' && displayCurrency === 'EUR') return 1 / rate;
    return 1; // unsupported pair
  }, [displayCurrency, exchangeRates]);

  // Convert a transaction to its display-currency monetary value
  const convertTxAmount = useCallback((tx) => {
    // Shares-based stock tx: shares * priceAtEntry gives native-currency amount, then convert
    if (tx.shares != null && tx.priceAtEntry != null && tx.ticker !== CASH_TICKER) {
      const nativeAmount = tx.shares * tx.priceAtEntry;
      const native = assetCurrencies[tx.ticker];
      if (!native || native === displayCurrency) return nativeAmount;
      return nativeAmount * getConversionRate(native, tx.date);
    }
    // Legacy amount-based tx or cash tx
    const storedCurrency = tx.currency || (tx.ticker === CASH_TICKER ? bankCurrency : assetCurrencies[tx.ticker]);
    if (!storedCurrency || storedCurrency === displayCurrency) return tx.amount;
    return tx.amount * getConversionRate(storedCurrency, tx.date);
  }, [assetCurrencies, bankCurrency, displayCurrency, getConversionRate]);

  const needsConversion = useMemo(() => {
    return Object.values(assetCurrencies).some((c) => c !== displayCurrency) ||
           bankCurrency !== displayCurrency;
  }, [assetCurrencies, displayCurrency, bankCurrency]);

  const convertedChartData = useMemo(() => {
    if (!needsConversion || chartData.length === 0 || exchangeRates.length === 0) return chartData;
    const tickers = [...new Set(transactions.filter((tx) => tx.ticker !== CASH_TICKER).map((tx) => tx.ticker))];
    // Build forward-filled rate map for fast lookup
    const rateMap = new Map();
    let lastRate = null;
    const allDates = chartData.map((p) => p.date);
    let rateIdx = 0;
    for (const date of allDates) {
      while (rateIdx < exchangeRates.length && exchangeRates[rateIdx].date <= date) {
        lastRate = exchangeRates[rateIdx].rate;
        rateIdx++;
      }
      if (lastRate != null) rateMap.set(date, lastRate);
    }
    return chartData.map((point) => {
      const converted = { date: point.date };
      let total = 0;
      const eurusd = rateMap.get(point.date);
      for (const ticker of tickers) {
        const val = point[ticker];
        if (val == null) continue;
        const native = assetCurrencies[ticker];
        if (!native || native === displayCurrency || !eurusd) {
          converted[ticker] = val;
        } else if (native === 'EUR' && displayCurrency === 'USD') {
          converted[ticker] = Math.round(val * eurusd * 100) / 100;
        } else if (native === 'USD' && displayCurrency === 'EUR') {
          converted[ticker] = Math.round(val / eurusd * 100) / 100;
        } else {
          converted[ticker] = val;
        }
        total += converted[ticker];
      }
      // Cash: convert if bank currency differs from display currency
      if (point[CASH_TICKER] != null) {
        if (bankCurrency && bankCurrency !== displayCurrency && eurusd) {
          if (bankCurrency === 'EUR' && displayCurrency === 'USD') {
            converted[CASH_TICKER] = Math.round(point[CASH_TICKER] * eurusd * 100) / 100;
          } else if (bankCurrency === 'USD' && displayCurrency === 'EUR') {
            converted[CASH_TICKER] = Math.round(point[CASH_TICKER] / eurusd * 100) / 100;
          } else {
            converted[CASH_TICKER] = point[CASH_TICKER];
          }
        } else {
          converted[CASH_TICKER] = point[CASH_TICKER];
        }
        total += converted[CASH_TICKER];
      }
      if (point['Total Portfolio'] != null) {
        converted['Total Portfolio'] = Math.round(total * 100) / 100;
      }
      return converted;
    });
  }, [chartData, needsConversion, exchangeRates, assetCurrencies, displayCurrency, transactions, bankCurrency]);

  // Converted stats use convertedChartData
  const convertedStats = useMemo(() => {
    if (!needsConversion || convertedChartData.length === 0) return stats;
    // Recompute stats on converted data
    const activeTx = visibleTransactions.filter((tx) => livePriceCache?.[tx.ticker]?.length > 0);
    if (activeTx.length === 0) return stats;
    const tickers = [...new Set(activeTx.map((tx) => tx.ticker))];
    const names = Object.fromEntries(Object.entries(selectedAssets).map(([t, a]) => [t, a.name]));
    const colors = Object.fromEntries(Object.entries(selectedAssets).map(([t, a]) => [t, a.color]));
    // Convert transaction amounts to display currency for stats
    const convertedTx = activeTx.map((tx) => ({ ...tx, amount: convertTxAmount(tx) }));
    const visibleStats = computeStats(convertedChartData, tickers, convertedTx, names, colors);
    // Also compute hidden asset stats
    const hiddenTx = transactions.filter((tx) => hiddenAssets.has(tx.ticker) && livePriceCache?.[tx.ticker]?.length > 0);
    if (hiddenTx.length > 0) {
      const hiddenRaw = simulate(livePriceCache, hiddenTx);
      const hiddenConverted = !needsConversion ? hiddenRaw : hiddenRaw.map((point) => {
        const cp = { date: point.date };
        for (const key of Object.keys(point)) {
          if (key === 'date') continue;
          const native = key === CASH_TICKER ? bankCurrency : assetCurrencies[key];
          const eurusd = exchangeRateMap.get(point.date);
          if (!native || native === displayCurrency || !eurusd || key === 'Total Portfolio') {
            cp[key] = point[key];
          } else if (native === 'EUR' && displayCurrency === 'USD') {
            cp[key] = Math.round(point[key] * eurusd * 100) / 100;
          } else if (native === 'USD' && displayCurrency === 'EUR') {
            cp[key] = Math.round(point[key] / eurusd * 100) / 100;
          } else {
            cp[key] = point[key];
          }
        }
        return cp;
      });
      const hiddenTickers = [...new Set(hiddenTx.map((tx) => tx.ticker))];
      const convertedHiddenTx = hiddenTx.map((tx) => ({ ...tx, amount: convertTxAmount(tx) }));
      const hiddenStats = computeStats(hiddenConverted, hiddenTickers, convertedHiddenTx, names, colors).filter((s) => !s.isPortfolio);
      return [...visibleStats, ...hiddenStats];
    }
    return visibleStats;
  }, [needsConversion, convertedChartData, stats, visibleTransactions, transactions, selectedAssets, hiddenAssets, livePriceCache, assetCurrencies, displayCurrency, exchangeRateMap, convertTxAmount, bankCurrency]);

  // Extract current share counts from raw chart data (units don't depend on currency)
  const currentShares = useMemo(() => {
    if (chartData.length === 0) return {};
    const last = chartData[chartData.length - 1];
    const shares = {};
    selectedTickers.forEach((t) => {
      const units = last[t + '_units'];
      if (units != null && units > 0) shares[t] = units;
    });
    return shares;
  }, [chartData, selectedTickers]);

  // Auto-compute modalAmount when in shares mode (uses closing price from cache or fetches on-demand)
  useEffect(() => {
    if (modalInputMode !== 'shares') return;
    const shares = Number(modalShares);
    if (!shares || shares <= 0) { setModalAmount(0); if (!priceTouched) setModalPrice(null); return; }
    const ticker = stagedAsset?.symbol || sellTicker || editingTx?.ticker;
    if (!ticker) return;

    // Try the live price cache first
    const cached = livePriceCache?.[ticker];
    if (cached?.length) {
      const entry = cached.findLast(p => p.date <= modalDate) || cached[0];
      const closingPrice = entry?.price;
      if (closingPrice && isFinite(closingPrice)) {
        const native = assetCurrencies[ticker] || displayCurrency;
        const rate = getConversionRate(native, modalDate);
        setModalAmount(Math.round(shares * closingPrice * rate * 100) / 100);
        if (!priceTouched) setModalPrice(closingPrice);
        return;
      }
    }

    // No cached price — fetch on-demand for this ticker/date
    let cancelled = false;
    const epoch = epochRef.current;
    setModalAmount(0);
    if (!priceTouched) setModalPrice(null);
    const period1 = Math.floor(new Date(modalDate + 'T00:00:00').getTime() / 1000) - 86400 * 7;
    const period2 = Math.floor(new Date(modalDate + 'T00:00:00').getTime() / 1000) + 86400;
    fetch(`/api/chart/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${period1}&period2=${period2}&interval=1d`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (cancelled || epoch !== epochRef.current) return;
        const result = data?.chart?.result?.[0];
        if (!result?.timestamp) return;
        const timestamps = result.timestamp;
        const closes = result.indicators?.adjclose?.[0]?.adjclose || result.indicators?.quote?.[0]?.close || [];
        // Find the closest price on or before modalDate
        let closingPrice = null;
        for (let i = timestamps.length - 1; i >= 0; i--) {
          const d = new Date(timestamps[i] * 1000).toISOString().split('T')[0];
          if (d <= modalDate && closes[i] != null) { closingPrice = closes[i]; break; }
        }
        if (!closingPrice) closingPrice = closes.findLast(c => c != null);
        if (!closingPrice || !isFinite(closingPrice)) return;
        const nativeCur = result.meta?.currency?.toUpperCase() || displayCurrency;
        const rate = getConversionRate(nativeCur, modalDate);
        setModalAmount(Math.round(shares * closingPrice * rate * 100) / 100);
        if (!priceTouched) setModalPrice(closingPrice);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [modalInputMode, modalShares, modalDate, stagedAsset, sellTicker, editingTx, livePriceCache, assetCurrencies, displayCurrency, getConversionRate, priceTouched]);

  const chartTickers = selectedTickers.filter((t) => !hiddenAssets.has(t) && livePriceCache?.[t]);

  const chartRangeCutoff = useMemo(() => {
    if (chartRange === 'ALL') return null;
    const now = new Date();
    switch (chartRange) {
      case '24H': now.setDate(now.getDate() - 1); break;
      case '1W': now.setDate(now.getDate() - 7); break;
      case '1M': now.setMonth(now.getMonth() - 1); break;
      case '6M': now.setMonth(now.getMonth() - 6); break;
      case '12M': now.setFullYear(now.getFullYear() - 1); break;
      case 'YTD': return `${now.getFullYear()}-01-01`;
      case '5Y': now.setFullYear(now.getFullYear() - 5); break;
      default: return null;
    }
    return now.toISOString().split('T')[0];
  }, [chartRange]);

  const filteredChartData = useMemo(() => {
    if (!chartRangeCutoff || convertedChartData.length === 0) return convertedChartData;
    return convertedChartData.filter(p => p.date >= chartRangeCutoff);
  }, [convertedChartData, chartRangeCutoff]);

  const oldestStockTxDate = useMemo(() => {
    const stockTxs = visibleTransactions.filter(tx => tx.ticker !== CASH_TICKER);
    if (stockTxs.length === 0) return null;
    return stockTxs.reduce((min, tx) => tx.date < min ? tx.date : min, stockTxs[0].date);
  }, [visibleTransactions]);

  const filteredStockChartData = useMemo(() => {
    if (!oldestStockTxDate) return filteredChartData;
    // Pad 30 days before first stock tx, same as the global fetch padding
    const padded = new Date(oldestStockTxDate);
    padded.setDate(padded.getDate() - 30);
    const stockStart = padded.toISOString().split('T')[0];
    const cutoff = chartRangeCutoff && chartRangeCutoff > stockStart ? chartRangeCutoff : stockStart;
    return convertedChartData.filter(p => p.date >= cutoff);
  }, [convertedChartData, chartRangeCutoff, oldestStockTxDate, filteredChartData]);

  // ─── Live quotes for all tickers

  useEffect(() => {
    if (!priceCache) return;
    if (authPhase === 'checking') return;
    const hydrationOwner = authPhase === 'guest' ? 'guest' : user?.id;
    if (hydratingUserRef.current !== hydrationOwner) return;
    const epoch = epochRef.current;
    const tickers = Object.keys(priceCache).filter((t) => t !== CASH_TICKER && priceCache[t]?.length > 0);
    if (tickers.length === 0) return;
    // Only fetch tickers we don't already have a quote for today
    const needed = tickers.filter((t) => liveQuotes[t]?.date !== TODAY);
    if (needed.length === 0) return;
    let cancelled = false;
    Promise.all(needed.map((t) => fetchQuote(t).then((q) => [t, q]).catch(() => [t, null])))
      .then((results) => {
        if (cancelled || epoch !== epochRef.current) return;
        const updates = {};
        results.forEach(([t, q]) => { if (q) updates[t] = q; });
        if (Object.keys(updates).length > 0) {
          setLiveQuotes((prev) => ({ ...prev, ...updates }));
        }
      });
    return () => { cancelled = true; };
  }, [priceCache, authPhase, user?.id]);

  // Build two marker sets: per-asset line + Total Portfolio line
  const { assetMarkers, portfolioMarkers } = useMemo(() => {
    if (convertedChartData.length === 0) return { assetMarkers: [], portfolioMarkers: [] };
    const dateIndex = new Map(convertedChartData.map((p, i) => [p.date, i]));
    const asset = [];
    const portfolio = [];
    visibleTransactions.forEach((tx) => {
      let idx = dateIndex.get(tx.date);
      if (idx == null) idx = convertedChartData.findIndex((p) => p.date >= tx.date);
      if (idx == null || idx < 0) return;
      const point = convertedChartData[idx];
      const tickerVal = point[tx.ticker];
      if (tickerVal != null) {
        asset.push({ ...tx, chartDate: point.date, value: tickerVal });
      }
      const totalVal = point['Total Portfolio'];
      if (totalVal != null) {
        portfolio.push({ ...tx, chartDate: point.date, value: totalVal });
      }
    });
    return { assetMarkers: asset, portfolioMarkers: portfolio };
  }, [convertedChartData, visibleTransactions]);

  const handleLegendClick = useCallback((e) => {
    const key = e.dataKey;
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  // ─── Render ───────────────────────────────────────────────────────────────

  const toggleDark = useCallback(() => {
    const next = !dark;
    setDark(next);
    if (authPhase === 'guest' || !user) {
      try { localStorage.setItem('investo-dark', String(next)); } catch { /* ignore */ }
      return;
    }
    profilePrefsRef.current = { ...profilePrefsRef.current, dark_mode: next };
    profileDirtyRef.current = true;
    updateCacheProfile();
    pushProfile();
  }, [dark, user, authPhase, updateCacheProfile, pushProfile]);

  const toggleCurrency = useCallback((value) => {
    const next = value === 'USD' || value === 'EUR' ? value : (displayCurrency === 'USD' ? 'EUR' : 'USD');
    if (next === displayCurrency) return;
    setDisplayCurrency(next);
    _displayCurrency = next;
    if (authPhase === 'guest' || !user) {
      try { localStorage.setItem('investo-currency', next); } catch { /* ignore */ }
      return;
    }
    profilePrefsRef.current = { ...profilePrefsRef.current, display_currency: next };
    profileDirtyRef.current = true;
    updateCacheProfile();
    pushProfile();
  }, [displayCurrency, user, authPhase, updateCacheProfile, pushProfile]);


  // ─── Auth flows: setup / migration / forced reset / security ─────────────

  const randB64 = (n) => b64encode(globalThis.crypto.getRandomValues(new Uint8Array(n)));

  const validateNewPassphrase = (pass, confirm) => {
    const p = typeof pass === 'string' ? pass : '';
    const norm = p.normalize('NFC');
    const cp = Array.from(norm).length;
    if (cp < 12) return { ok: false, error: 'Passphrase must be at least 12 characters' };
    if (cp > 1024) return { ok: false, error: 'Passphrase must be 1024 characters or fewer' };
    if (typeof confirm !== 'string' || confirm.normalize('NFC') !== norm) return { ok: false, error: 'Passphrases do not match' };
    return { ok: true, normalized: norm };
  };

  const selectedMirrorKeys = (st) => {
    const keys = [];
    const mirrors = st?.mirrors || [];
    for (const m of mirrors) {
      if (m.status === 'ok') {
        if (m.checked) keys.push(m.key);
        else if (st?.deleteUnchecked) keys.push(m.key);
      } else if (m.deleteChecked) {
        keys.push(m.key);
      }
    }
    if (st?.guestStatus === 'ok') {
      if (st.guestChecked || st.guestDeleteChecked || st.deleteUnchecked) keys.push('investo-portfolio');
    } else if (st?.guestStatus === 'unreadable') {
      if (st.guestDeleteChecked) keys.push('investo-portfolio');
    }
    return Array.from(new Set(keys));
  };

  const freshPortfolioName = (usedNames) => {
    for (let n = 1; n < 100000; n++) {
      const cand = `Portfolio ${n}`;
      if (!usedNames.has(cand)) { usedNames.add(cand); return cand; }
    }
    return 'Portfolio';
  };

  const previewLocalDroppedCount = (data, locator, name, now) => {
    if (!data) return 0;
    try {
      const conv = guestLocalToVaultPortfolio(data, {
        now, idMap: {}, frozen: false, portfolioLocator: locator, name,
      });
      return conv.ok ? (conv.dropped || []).length : 0;
    } catch { return 0; }
  };

  const buildSetupVault = (st, opts = {}) => {
    const frozen = opts.frozen === true;
    const baseCtx = st.mapContext && typeof st.mapContext === 'object'
      ? st.mapContext
      : { now: new Date().toISOString(), idMap: {} };
    const ctx = { now: baseCtx.now, idMap: baseCtx.idMap || {}, frozen };
    let vault;
    let legacyDropped = [];
    if (st.kind === 'migration') {
      const mapped = mapLegacyToVault(st.snapshot, ctx);
      if (!mapped.ok) return mapped;
      vault = JSON.parse(JSON.stringify(mapped.vault));
      legacyDropped = mapped.dropped || [];
    } else {
      vault = { schema: 1, portfolios: [] };
    }
    const extraDropped = [];
    const usedIds = new Set(vault.portfolios.map((p) => p.id));
    const usedNames = new Set(vault.portfolios.map((p) => p.name));
    const addLocalDoc = (data, locator, name) => {
      const conv = guestLocalToVaultPortfolio(data, {
        now: ctx.now, idMap: ctx.idMap, frozen, portfolioLocator: locator, name,
      });
      if (!conv.ok) return { ok: false, added: false };
      const convDropped = conv.dropped || [];
      if (conv.portfolio.transactions.length === 0 && conv.portfolio.assets.length === 0 && convDropped.length > 0) {
        extraDropped.push(...convDropped);
        return { ok: true, added: false, dropped: convDropped };
      }
      let p = conv.portfolio;
      if (usedIds.has(p.id)) {
        for (let n = 1; n < 100; n++) {
          const conv2 = guestLocalToVaultPortfolio(data, {
            now: ctx.now, idMap: ctx.idMap, frozen, portfolioLocator: `${locator}#${n}`, name,
          });
          if (conv2.ok && !usedIds.has(conv2.portfolio.id)) { p = conv2.portfolio; break; }
        }
        if (usedIds.has(p.id)) return { ok: false, added: false };
      }
      usedIds.add(p.id);
      usedNames.add(p.name);
      vault.portfolios.push(p);
      extraDropped.push(...convDropped);
      return { ok: true, added: true, dropped: convDropped };
    };
    // Apply mirror diffs to matching legacy portfolios first.
    for (const m of st.mirrors || []) {
      if (!(m.matching && m.diff)) continue;
      if (!m.checked || m.status !== 'ok') continue;
      const targetId = m.matchingPid || m.pid;
      const hit = vault.portfolios.find((x) => x.id === targetId)
        || vault.portfolios.find((x) => typeof x.id === 'string' && typeof m.pid === 'string' && x.id.toLowerCase() === m.pid.toLowerCase());
      if (!hit) continue;
      const p = hit;
      const d = m.diff;
      if (m.optPrice && Array.isArray(d.priceOverrides)) {
        for (const o of d.priceOverrides) {
          const tx = (p.transactions || []).find((t) => t.id === o.id);
          if (tx) tx.price = o.price;
        }
      }
      if (m.optLocalTx && Array.isArray(d.localOnlyTransactions)) {
        for (const tx of d.localOnlyTransactions) {
          if (!(p.transactions || []).some((t) => t.id === tx.id)) {
            p.transactions = p.transactions || [];
            p.transactions.push(JSON.parse(JSON.stringify(tx)));
          }
        }
      }
      if (m.optChangedTx && Array.isArray(d.changedTransactions)) {
        for (const c of d.changedTransactions) {
          const idx = (p.transactions || []).findIndex((t) => t.id === c.id);
          if (idx >= 0) {
            const keepId = p.transactions[idx].id;
            p.transactions[idx] = { ...JSON.parse(JSON.stringify(c.local)), id: keepId };
          }
        }
      }
      if (m.optLocalAssets && Array.isArray(d.localOnlyAssets)) {
        p.assets = p.assets || [];
        for (const a of d.localOnlyAssets) {
          if (!p.assets.some((x) => x.ticker === a.ticker)) p.assets.push(JSON.parse(JSON.stringify(a)));
        }
      }
      if (m.optChangedAssets && Array.isArray(d.changedAssets)) {
        for (const c of d.changedAssets) {
          const idx = (p.assets || []).findIndex((x) => x.ticker === c.ticker);
          if (idx >= 0) {
            p.assets[idx] = { ...p.assets[idx], name: c.local.name, color: c.local.color, hidden: c.local.hidden === true };
          }
        }
      }
      p.updatedAt = ctx.now;
    }
    // Fresh extra portfolios, with deterministic naming precedence.
    if (st.kind === 'setup') {
      if (st.guestChecked && st.guest && (st.guestStatus === 'ok' || !st.guestStatus)) {
        addLocalDoc(st.guest, 'guest:local', 'Default');
      }
      for (const m of st.mirrors || []) {
        if (m.matching && m.diff) continue;
        if (m.status === 'ok' && m.checked) {
          addLocalDoc(m.data, `mirror:${m.pid || m.key}`, freshPortfolioName(usedNames));
        }
      }
    } else {
      for (const m of st.mirrors || []) {
        if (m.matching && m.diff) continue;
        if (m.status === 'ok' && m.checked) {
          addLocalDoc(m.data, `mirror:${m.pid || m.key}`, freshPortfolioName(usedNames));
        }
      }
      if (st.guestChecked && st.guest && (st.guestStatus === 'ok' || !st.guestStatus)) {
        addLocalDoc(st.guest, 'guest:local', freshPortfolioName(usedNames));
      }
    }
    if (vault.portfolios.length === 0) {
      const conv = guestLocalToVaultPortfolio(
        { transactions: [], selectedAssets: {}, hiddenAssets: [] },
        { now: ctx.now, idMap: ctx.idMap, frozen, portfolioLocator: 'fresh:default', name: 'Default' }
      );
      if (!conv.ok) return { ok: false, error: conv.error || 'Could not create default portfolio' };
      vault.portfolios.push(conv.portfolio);
    }
    const names = dedupePortfolioNames(vault.portfolios.map((p) => p.name));
    vault.portfolios.forEach((p, i) => { p.name = names[i] || p.name; });
    const validated = validateVault(vault);
    if (!validated.ok) return validated;
    return {
      ok: true,
      vault: validated.vault,
      dropped: [...legacyDropped, ...extraDropped],
      mapContext: { now: ctx.now, idMap: ctx.idMap },
    };
  };

  const finishCreateVault = async (st, vaultDoc, mode) => {
    const uid = userIdRef.current;
    if (!uid) return;
    const fail = (message) => setSetupState((prev) => ({ ...prev, busy: false, error: message }));
    const triage = (message) => setSetupState((prev) => ({ ...prev, busy: false, error: null, triage: { message } }));
    const liveCache = readVaultCache(uid);
    if (liveCache.status === 'damaged') {
      setSetupState((prev) => ({ ...prev, busy: false, cacheGate: { status: 'damaged', confirmed: false }, error: 'The local encrypted backup on this device is damaged. Confirm deletion before continuing.' }));
      return;
    }
    if (liveCache.status === 'ok' && !(st.cacheGate && st.cacheGate.confirmed)) {
      setSetupState((prev) => ({ ...prev, busy: false, cacheGate: { status: 'ok', confirmed: false }, error: 'Confirm overwriting the local encrypted backup before continuing.' }));
      return;
    }
    if (!hasCryptoSupport()) {
      fail('Unsupported browser');
      return;
    }
    const passCheck = validateNewPassphrase(st.passphrase, st.confirmPass ?? st.passphrase);
    if (!passCheck.ok) { fail(passCheck.error); return; }
    let recNorm;
    try {
      recNorm = normalizeRecoveryCode(st.recoveryInput || '');
    } catch {
      fail('Invalid recovery code');
      return;
    }
    if (recNorm !== st.recovery) {
      fail('Recovery code does not match');
      return;
    }
    const validated = validateVault(vaultDoc);
    if (!validated.ok) { fail(validated.error || 'Invalid vault'); return; }
    const finalVault = validated.vault;
    const mapContext = st.mapContext && typeof st.mapContext === 'object'
      ? st.mapContext
      : { now: new Date().toISOString(), idMap: {} };
    let frozenReplay = null;
    if (mode === 'migration') {
      try {
        const replay = buildSetupVault({ ...st, kind: 'migration', mapContext }, { frozen: true });
        if (!replay.ok) throw new Error(replay.error || 'Invalid frozen replay');
        frozenReplay = replay.vault;
        if (!compareVaultDeep(frozenReplay, finalVault)) {
          throw new Error('Mapped preview changed before migration');
        }
      } catch (e) {
        fail(e?.message || 'Could not verify deterministic migration mapping');
        return;
      }
    }
    let legacyIdentity = null;
    if (mode === 'migration') {
      const idRes = await fetchLegacyIdentity(supabase, uid);
      if (!idRes.ok) {
        fail(idRes.error || 'Could not verify legacy data before migration');
        return;
      }
      if (st.legacyIdentity && !sameLegacyIdentity(idRes, st.legacyIdentity)) {
        fail('Legacy data changed since the migration preview. Reload migration and review the updated preview.');
        return;
      }
      legacyIdentity = idRes;
    }
    let encrypted;
    let dekKey = null;
    let keysPayload = null;
    try {
      const generated = await generateDek();
      dekKey = generated.key;
      const raw = generated.raw;
      const salt = randB64(16);
      const recoverySalt = randB64(16);
      const passKek = await deriveKek(passCheck.normalized, salt, PBKDF2_ITERATIONS, 1);
      const passWrap = await wrapDek(raw, passKek, dekAad(uid, 1));
      const recKek = await deriveKek(recNorm, recoverySalt, PBKDF2_ITERATIONS, 1);
      const recWrap = await wrapDek(raw, recKek, recoveryAad(uid, 1));
      raw.fill(0);
      keysPayload = {
        kdf: 'PBKDF2-SHA256',
        iterations: PBKDF2_ITERATIONS,
        salt,
        wrapped_dek: passWrap.wrapped,
        wrapped_nonce: passWrap.nonce,
        recovery_salt: recoverySalt,
        recovery_wrapped_dek: recWrap.wrapped,
        recovery_nonce: recWrap.nonce,
        key_version: 1,
      };
      try {
        encrypted = await encryptVault(finalVault, dekKey, vaultAad(uid, 1));
      } catch (e) {
        if (String(e?.message || '').includes('plaintext exceeds')) {
          setOverLimitState({ type: 'over-limit', stage: 'plaintext' });
          setUiNotice('Vault too large');
          fail('Vault too large');
        } else {
          fail(e?.message || 'Could not encrypt vault');
        }
        return;
      }
      if (encrypted.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        setOverLimitState({ type: 'over-limit', stage: 'ciphertext' });
        setUiNotice('Vault too large');
        fail('Vault too large');
        return;
      }
    } catch (e) {
      fail(e?.message || 'Could not create encryption keys');
      return;
    }
    const vaultPayload = { version: 1, nonce: encrypted.nonce, ciphertext: encrypted.ciphertext };
    const keysMatchSent = (row) => !!row
      && row.user_id === uid
      && row.kdf === keysPayload.kdf
      && row.iterations === keysPayload.iterations
      && row.key_version === keysPayload.key_version
      && row.salt === keysPayload.salt
      && row.wrapped_dek === keysPayload.wrapped_dek
      && row.wrapped_nonce === keysPayload.wrapped_nonce
      && row.recovery_salt === keysPayload.recovery_salt
      && row.recovery_wrapped_dek === keysPayload.recovery_wrapped_dek
      && row.recovery_nonce === keysPayload.recovery_nonce;
    const vaultMatchesSent = (row) => !!row
      && row.user_id === uid
      && row.version === vaultPayload.version
      && row.nonce === vaultPayload.nonce
      && row.ciphertext === vaultPayload.ciphertext;
    const recheckRows = async () => {
      const [kv, vr] = await Promise.all([fetchVaultKeys(supabase, uid), fetchVault(supabase, uid)]);
      return { kv, vr };
    };
    const rollbackAttempt = async () => {
      const { kv, vr } = await recheckRows();
      if (!kv.ok || !vr.ok) return { ok: false, reason: 'read-failed' };
      if (!kv.row || !vr.row) return { ok: false, reason: 'partial' };
      if (!keysMatchSent(kv.row) || !vaultMatchesSent(vr.row)) return { ok: false, reason: 'mismatch' };
      const del = await deleteOwnVaultRows(supabase, uid);
      if (!del.ok) return { ok: false, reason: 'delete-failed' };
      return { ok: true };
    };
    const rollbackAndReport = async (message) => {
      const rb = await rollbackAttempt();
      sessionRef.current = { dekKey: null, keys: null };
      if (rb.ok) {
        fail(`${message} The new vault was rolled back; legacy data is untouched.`);
      } else {
        triage(`${message} The new vault rows could not be safely rolled back; nothing was deleted automatically.`);
      }
    };
    const res = await createVaultRpc(supabase, keysPayload, vaultPayload);
    if (!res.ok) {
      const status = typeof res.status === 'number' ? res.status : 0;
      if (res.code === '23505') {
        const { kv, vr } = await recheckRows();
        if (!kv.ok || !vr.ok) {
          triage('Could not verify existing vault rows after a create conflict. Nothing was deleted.');
          return;
        }
        if (!kv.row || !vr.row) {
          triage('A vault conflict was reported but its rows could not be read back. Nothing was deleted.');
          return;
        }
        if (!(keysMatchSent(kv.row) && vaultMatchesSent(vr.row))) {
          triage('A different vault already exists for this account on another device. Nothing was overwritten or deleted.');
          return;
        }
      } else {
        const ambiguous = res.offline === true || !status || status >= 500 || status === 408 || status === 429;
        if (!ambiguous) {
          fail(res.error || 'Could not create vault');
          return;
        }
        const rb = await rollbackAttempt();
        if (rb.ok) {
          fail(`${res.error || 'Could not create vault.'} Nothing was saved; retry when the connection is stable.`);
        } else if (rb.reason === 'delete-failed') {
          triage('Vault creation could not be confirmed and rolling back the temporary rows failed. Retry to re-check your account; legacy data is untouched.');
        } else {
          triage('Vault creation could not be confirmed safely and the existing rows do not match this attempt. Nothing was deleted; retry to re-check your account.');
        }
        return;
      }
    }
    if (mode === 'migration') {
      const postId = await fetchLegacyIdentity(supabase, uid);
      if (!postId.ok) { await rollbackAndReport('Could not verify legacy data after creating the vault.'); return; }
      if (!sameLegacyIdentity(postId, legacyIdentity)) { await rollbackAndReport('Legacy data changed during migration.'); return; }
      const lvPost = await loadLegacyVault(supabase, uid);
      if (!lvPost.ok) { await rollbackAndReport('Could not re-read legacy data after creating the vault.'); return; }
      let postMapped;
      try {
        postMapped = buildSetupVault({ ...st, kind: 'migration', snapshot: lvPost.snapshot, mapContext }, { frozen: true });
      } catch (e) {
        postMapped = { ok: false, error: e?.message || 'Deterministic replay failed' };
      }
      if (!postMapped.ok || !compareVaultDeep(postMapped.vault, frozenReplay)) {
        await rollbackAndReport('Legacy data mapping changed during migration.');
        return;
      }
      const vr = await fetchVault(supabase, uid);
      if (!vr.ok) { await rollbackAndReport('Could not verify the new vault after creating it.'); return; }
      if (!vr.row) {
        triage('The new vault row is missing after creation. Nothing was deleted; retry to re-check your account.');
        return;
      }
      if (!vaultMatchesSent(vr.row)) {
        triage('A different vault row was found after creation. Nothing was deleted.');
        return;
      }
      let decVault;
      try {
        decVault = await decryptVault(vr.row.nonce, vr.row.ciphertext, dekKey, vaultAad(uid, vr.row.version));
      } catch {
        await rollbackAndReport('The created vault could not be decrypted for verification.');
        return;
      }
      const decVal = validateVault(decVault);
      if (!decVal.ok || !compareVaultDeep(decVal.vault, frozenReplay)) {
        await rollbackAndReport('The created vault did not match the deterministic legacy mapping.');
        return;
      }
    }
    let keysRow = null;
    const kr = await fetchVaultKeys(supabase, uid);
    if (kr.ok && kr.row) {
      if (!keysMatchSent(kr.row)) {
        triage('Vault keys differ from what this setup wrote. Nothing was deleted; retry to re-check your account.');
        return;
      }
      const kv = validateVaultKeysRow(kr.row, uid);
      if (!kv.ok) {
        if (mode === 'migration') { await rollbackAndReport(kv.error || 'Vault keys could not be verified'); }
        else {
          const rb = await rollbackAttempt();
          if (rb.ok) fail(`${kv.error || 'Vault keys could not be verified'} The new vault was rolled back.`);
          else triage(`${kv.error || 'Vault keys could not be verified'} The new vault rows could not be safely rolled back; nothing was deleted automatically.`);
        }
        return;
      }
      keysRow = kv.keys;
    } else if (kr.ok) {
      triage('Vault keys are missing after setup. Retry to re-check your account.');
      return;
    } else {
      keysRow = { ...keysPayload, user_id: uid, wrap_seq: 1, created_at: null, updated_at: null };
    }
    if (mode === 'migration') {
      const preCleanupId = await fetchLegacyIdentity(supabase, uid);
      if (!preCleanupId.ok) { await rollbackAndReport('Could not verify legacy data before cleanup.'); return; }
      if (!sameLegacyIdentity(preCleanupId, legacyIdentity)) { await rollbackAndReport('Legacy data changed during migration.'); return; }
    }
    const ref = { version: 1, nonce: encrypted.nonce, sha256: await sha256Hex(encrypted.ciphertext) };
    const ownedLocalKeys = selectedMirrorKeys(st);
    ownedLocalKeysRef.current = ownedLocalKeys;
    sessionRef.current = { dekKey, keys: keysRow };
    const clean = { version: 1, nonce: encrypted.nonce, ciphertext: encrypted.ciphertext };
    const profileForCache = normalizeProfilePrefs(clientProfileRef.current || { dark_mode: false, display_currency: 'EUR' });
    const preCache = {
      keys: keysRow,
      profile: profileForCache,
      profileDirty: false,
      pending: false,
      baseVersion: 1,
      version: 1,
      nonce: encrypted.nonce,
      ciphertext: encrypted.ciphertext,
      base: ref,
      lastSent: null,
      ownedLocalKeys: [...ownedLocalKeys],
    };
    const preWrite = writeVaultCache(uid, preCache);
    if (preWrite.ok) {
      cacheStatusRef.current = 'ok';
      cacheRef.current = preCache;
      lastCacheSigRef.current = JSON.stringify([1, 1, encrypted.nonce, encrypted.ciphertext, ref, null, false]);
    }
    const seedPrefs = mode === 'migration'
      ? migrationUiPrefs(st.snapshot?.viewStates, finalVault)
      : { viewStates: defaultViewStates(), activePortfolioId: null, checkedPortfolioIds: [] };
    let cleanRes = null;
    let staleRes = null;
    if (mode === 'migration') {
      cleanRes = await cleanupAfterMigration(supabase, uid);
      if (ownedLocalKeys.length > 0) clearCurrentUserLocalKeys(uid, ownedLocalKeys);
      writeUiPrefs(uid, seedPrefs);
    } else {
      if (ownedLocalKeys.length > 0) clearCurrentUserLocalKeys(uid, ownedLocalKeys);
      try {
        staleRes = await cleanupStaleProfile(supabase, uid);
      } catch (e) {
        staleRes = { ok: false, error: e?.message || 'Could not clean up stale profile data' };
      }
      writeUiPrefs(uid, seedPrefs);
    }
    forceResetRef.current = null;
    finishUnlocked({
      uid,
      vault: finalVault,
      keysRow,
      baseVersion: 1,
      base: ref,
      cacheClean: clean,
      profileDirty: false,
      serverPrefs: clientProfileRef.current || { dark_mode: false, display_currency: 'EUR' },
      cache: { ownedLocalKeys },
      seedUiPrefs: seedPrefs,
    });
    setSetupState(null);
    if (mode === 'migration') {
      if (!cleanRes || !cleanRes.ok) {
        setLeftoverInfo({ kind: 'loading' });
        checkLeftovers(uid);
      } else {
        setLeftoverInfo(null);
      }
    } else {
      if (staleRes && !staleRes.ok) setLeftoverInfo({ kind: 'stale-error', error: staleRes.error || 'Could not clean up stale profile data' });
      else { setLeftoverInfo(null); checkLeftovers(uid); }
    }
  };

  const handleSetupTriageRetry = useCallback(() => {
    setSetupState(null);
    setOverLimitState(null);
    if (userRef.current) bootUser(userRef.current);
    else changePhase('checking');
  }, [bootUser, changePhase]);

  const handleSetupCacheOverwrite = useCallback(() => {
    setSetupState((prev) => (prev && prev.cacheGate ? { ...prev, cacheGate: { ...prev.cacheGate, confirmed: true }, error: null } : prev));
  }, []);

  const handleSetupDeleteDamagedCache = useCallback(() => {
    const uid = userIdRef.current;
    if (!uid) return;
    if (!window.confirm('Delete the damaged local encrypted backup? This cannot be undone.')) return;
    clearVaultCache(uid);
    setCacheStatusAndRef('absent', null);
    setCacheDamagedNotice(false);
    setSetupState((prev) => (prev ? { ...prev, cacheGate: null, error: null } : prev));
    setBootError((b) => (b && b.type === 'cache-damaged' ? null : b));
  }, []);

  const handleSetupAction = async () => {
    const st = setupState;
    if (!st || st.busy) return;
    if (st.triage) return;
    if (st.cacheGate && !st.cacheGate.confirmed) return;
    if (st.step === 'passphrase') {
      const check = validateNewPassphrase(st.passphrase, st.confirmPass ?? st.passphrase);
      if (!check.ok) { setSetupState({ ...st, error: check.error }); return; }
      setSetupState({
        ...st,
        step: 'recovery',
        recovery: st.recovery || generateRecoveryCode(),
        recoveryInput: '',
        error: null,
      });
      return;
    }
    setSetupState({ ...st, busy: true, error: null });
    const built = buildSetupVault(st);
    if (!built.ok) { setSetupState({ ...st, busy: false, error: built.error || 'Invalid vault' }); return; }
    const nextSt = {
      ...st,
      mapContext: built.mapContext,
      dropped: built.dropped && built.dropped.length ? built.dropped : (st.dropped || []),
    };
    setSetupState((prev) => (prev ? { ...prev, mapContext: built.mapContext, dropped: nextSt.dropped } : prev));
    await finishCreateVault(nextSt, built.vault, st.kind === 'migration' ? 'migration' : 'setup');
  };

  const loadMigrationState = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid || !supabase) return;
    setSetupState({ kind: 'migration', loading: true, step: 'preflight', busy: false, error: null });
    const lv = await loadLegacyVault(supabase, uid);
    if (!lv.ok) {
      setSetupState({ kind: 'migration', loading: false, error: lv.error || 'Could not load legacy data' });
      return;
    }
    const mapContext = { now: new Date().toISOString(), idMap: {} };
    const mapped = mapLegacyToVault(lv.snapshot, mapContext);
    if (!mapped.ok) {
      setSetupState({ kind: 'migration', loading: false, error: mapped.error || 'Could not map legacy data' });
      return;
    }
    const legacyPortfolioIds = new Set((mapped.vault.portfolios || []).map((x) => x.id));
    const idRes = await fetchLegacyIdentity(supabase, uid);
    if (!idRes.ok || !idRes.digest) {
      setSetupState({ kind: 'migration', loading: false, error: idRes.error || 'Could not verify legacy data' });
      return;
    }
    const mirrors = readLegacyMirrors(uid).map((m) => {
      const raw = m.status === 'unreadable' ? readRawLocalItem(m.key) : null;
      const previewDropped = m.status === 'ok'
        ? previewLocalDroppedCount(m.data, `preview:${m.key}`, 'Preview', mapContext.now)
        : 0;
      if (m.status !== 'ok') {
        return {
          key: m.key, pid: m.pid, status: m.status, data: null, error: m.error, raw,
          checked: false, matching: false, matchingPid: null, diff: null, deleteChecked: false, previewDropped,
        };
      }
      const matchingPid = legacyPortfolioIds.has(m.pid) ? m.pid : (() => {
        const hit = (mapped.vault.portfolios || []).find((x) => typeof x.id === 'string' && x.id.toLowerCase() === String(m.pid || '').toLowerCase());
        return hit ? hit.id : null;
      })();
      const matching = !!matchingPid;
      const diff = matching ? diffMirrorAgainstLegacy(mapped.vault, m.data, matchingPid) : null;
      return {
        key: m.key, pid: m.pid, status: m.status, data: m.data, error: m.error, raw,
        matching, matchingPid, diff, previewDropped,
        checked: matching,
        optPrice: matching,
        optLocalTx: false, optChangedTx: false, optLocalAssets: false, optChangedAssets: false,
        deleteChecked: false,
      };
    });
    const guestRes = getGuestLocalPortfolio();
    const guestData = guestRes.status === 'ok' ? guestRes.data : null;
    const guestRaw = guestRes.status === 'unreadable' ? guestRes.raw : null;
    const guestPreviewDropped = previewLocalDroppedCount(guestData, 'preview:guest', 'Preview', mapContext.now);
    const cacheRes = readVaultCache(uid);
    const cacheGate = cacheRes.status === 'ok'
      ? { status: 'ok', confirmed: false, ack: false }
      : cacheRes.status === 'damaged'
        ? { status: 'damaged', confirmed: false }
        : null;
    setSetupState({
      kind: 'migration', loading: false, step: 'passphrase', busy: false, error: null,
      cacheGate,
      snapshot: lv.snapshot, mapContext,
      vault: mapped.vault, dropped: mapped.dropped || [],
      apiKeyCount: lv.snapshot.apiKeyCount || 0,
      mirrors,
      guest: guestData, guestStatus: guestRes.status, guestRaw, guestPreviewDropped,
      guestChecked: false, deleteUnchecked: false, guestDeleteChecked: false,
      passphrase: '', confirmPass: '', recovery: null, recoveryInput: '',
      backupAck: false,
      legacyIdentity: {
        digest: idRes.digest,
        portfolioIds: idRes.portfolioIds,
        assetIds: idRes.assetIds,
        transactionIds: idRes.transactionIds,
        counts: idRes.counts,
      },
    });
  }, []);

  useEffect(() => {
    if (authPhase === 'setup' && (!setupState || setupState.kind !== 'setup')) {
      const uid = userIdRef.current;
      const now = new Date().toISOString();
      const mirrors = uid ? readLegacyMirrors(uid).map((m) => {
        const raw = m.status === 'unreadable' ? readRawLocalItem(m.key) : null;
        const previewDropped = m.status === 'ok'
          ? previewLocalDroppedCount(m.data, `preview:${m.key}`, 'Preview', now)
          : 0;
        return {
          key: m.key, pid: m.pid, status: m.status, data: m.data || null, error: m.error, raw, previewDropped,
          checked: false, matching: false, matchingPid: null, diff: null, deleteChecked: false,
        };
      }) : [];
      const guestRes = getGuestLocalPortfolio();
      const guestData = guestRes.status === 'ok' ? guestRes.data : null;
      const guestRaw = guestRes.status === 'unreadable' ? guestRes.raw : null;
      const guestPreviewDropped = previewLocalDroppedCount(guestData, 'preview:guest', 'Preview', now);
      const cacheRes = uid ? readVaultCache(uid) : { status: 'absent' };
      const cacheGate = cacheRes.status === 'ok'
        ? { status: 'ok', confirmed: false }
        : cacheRes.status === 'damaged'
          ? { status: 'damaged', confirmed: false }
          : null;
      setSetupState({
        kind: 'setup', step: 'passphrase', busy: false, error: null,
        cacheGate,
        apiKeyCount: bootState?.legacyApiKeyCount || 0,
        mirrors, guest: guestData, guestStatus: guestRes.status, guestRaw, guestPreviewDropped,
        guestChecked: false, guestDeleteChecked: false, deleteUnchecked: false,
        passphrase: '', confirmPass: '', recovery: null, recoveryInput: '',
      });
    } else if (authPhase === 'migration' && (!setupState || setupState.kind !== 'migration')) {
      loadMigrationState();
    }
  }, [authPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDeleteLegacyStartEmpty = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    if (!setupState?.backupAck || setupState.busy) return;
    setSetupState((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
    const res = await cleanupAfterMigration(supabase, uid);
    if (!res.ok) {
      setSetupState((prev) => ({ ...prev, busy: false, error: 'Could not delete all legacy plaintext rows. Retry or sign out.' }));
      return;
    }
    setOverLimitState(null);
    setLeftoverInfo(null);
    const cacheRes = readVaultCache(uid);
    const cacheGate = cacheRes.status === 'ok'
      ? { status: 'ok', confirmed: false }
      : cacheRes.status === 'damaged'
        ? { status: 'damaged', confirmed: false }
        : null;
    setSetupState({
      kind: 'setup', step: 'passphrase', busy: false, error: null,
      cacheGate,
      apiKeyCount: 0,
      mirrors: [], guest: null, guestStatus: 'absent', guestRaw: null, guestPreviewDropped: 0,
      guestChecked: false, guestDeleteChecked: false, deleteUnchecked: false,
      passphrase: '', confirmPass: '', recovery: null, recoveryInput: '', backupAck: false,
    });
    changePhase('setup');
  }, [changePhase, setupState]);

  const handleResetVault = useCallback(async () => {
    if (!window.confirm('Reset vault? This deletes the encrypted cloud copy and local cache on this device.')) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    const res = await deleteOwnVaultRows(supabase, uid);
    if (!res.ok) {
      setBootError({ type: 'reset-partial', message: 'Could not reset vault completely. Retry or sign out.', steps: res.steps });
      return;
    }
    clearVaultCache(uid);
    setCacheStatusAndRef('absent', null);
    resetSensitiveState({ keepUser: true });
    setBootError(null);
    if (userRef.current) bootUser(userRef.current); else changePhase('checking');
  }, [resetSensitiveState]);

  const handleDeleteOrphanVault = useCallback(async () => {
    if (!window.confirm('Set up a new encrypted vault? The existing cloud vault row will be deleted.')) return;
    await handleResetVault();
  }, [handleResetVault]);

  const handleRollbackToMigration = useCallback(async () => {
    if (!window.confirm('Roll back encryption setup and migrate legacy data? This deletes this account\'s encrypted vault and keys, then opens migration. Legacy plaintext rows are untouched.')) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    const res = await deleteOwnVaultRows(supabase, uid);
    if (!res.ok) {
      setBootError({ type: 'reset-partial', message: 'Could not roll back encryption setup completely. Retry or sign out.', steps: res.steps });
      return;
    }
    setBootError(null);
    resetSensitiveState({ keepUser: true });
    if (userRef.current) { userRef.current = userRef.current; }
    changePhase('migration');
  }, [changePhase, resetSensitiveState]);

  const handleRetryBootAfterDelete = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) { handleRetryBoot(); return; }
    const res = await deleteOwnVaultRows(supabase, uid);
    if (!res.ok) {
      setBootError({ type: 'reset-partial', message: 'Could not delete vault rows completely. Retry or sign out.', steps: res.steps });
      return;
    }
    clearVaultCache(uid);
    setCacheStatusAndRef('absent', null);
    resetSensitiveState({ keepUser: true });
    setBootError(null);
    if (userRef.current) bootUser(userRef.current); else changePhase('checking');
  }, [bootUser, changePhase, resetSensitiveState]);

  const handleRetryBoot = useCallback(() => {
    if (authFallbackBlockedRef.current && resolveAuthRef.current) {
      resolveAuthRef.current();
      return;
    }
    if (userRef.current) bootUser(userRef.current);
  }, [bootUser]);

  const handleChooseRegular = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase || accountChoiceBusy) return;
    const runId = bootRunRef.current;
    const stillCurrent = () => runId === bootRunRef.current && userRef.current?.id === uid;
    setAccountChoiceBusy(true);
    setAccountChoiceError(null);
    const marker = await setRegularModeMarker(supabase, uid, bootState?.viewStates || {});
    if (!stillCurrent()) return;
    if (!marker.ok) {
      setAccountChoiceBusy(false);
      setAccountChoiceError(marker.offline ? 'Could not reach sync service. Check your connection and try again.' : (marker.error || 'Could not set account type'));
      return;
    }
    const ok = await openRegularAccount(uid, clientProfileRef.current || { dark_mode: false, display_currency: 'EUR' }, {
      runId,
      seedViewStates: bootState?.viewStates || {},
    });
    if (!stillCurrent()) return;
    setAccountChoiceBusy(false);
    if (!ok) setAccountChoiceError('Could not open the regular account. Retry.');
  }, [accountChoiceBusy, bootState, openRegularAccount]);

  const handleChooseSecret = useCallback(() => {
    if (accountChoiceBusy) return;
    if (!hasCryptoSupport()) {
      setAccountChoiceError('Secret accounts require a browser with Web Crypto, CompressionStream, and DecompressionStream support.');
      return;
    }
    setAccountChoiceError(null);
    changePhase(bootState?.hasLegacyPortfolios ? 'migration' : 'setup');
  }, [accountChoiceBusy, bootState, changePhase]);

  // ─── Incomplete-setup cached Restore ─────────────────────────────────────

  const handleIncompleteRestoreSubmit = useCallback(async () => {
    const m = incompleteRestore;
    if (!m || m.busy || !m.mode || m.overLimit) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    const credType = m.credType || 'passphrase';
    const cred = m.cred || '';
    if (!cred.trim()) return;
    const epoch = epochRef.current;
    setIncompleteRestore((cur) => cur ? { ...cur, busy: true, error: null, wrapMismatch: false, damagedCopy: false } : cur);

    // 1. Re-read and validate the cached copy (cached keys validated before KDF).
    const cacheRes = readVaultCache(uid);
    if (cacheRes.status !== 'ok') {
      setCacheStatusAndRef(cacheRes.status, null);
      if (cacheRes.status === 'damaged') setCacheDamagedNotice(true);
      setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: cacheRes.status === 'damaged' ? 'The local encrypted backup on this device is damaged.' : 'No local encrypted backup is available.' } : cur);
      return;
    }
    const cache = cacheRes.cache;
    const cachedKeysVal = validateVaultKeysRow(cache.keys, uid);
    if (!cachedKeysVal.ok) {
      setCacheStatusAndRef('damaged', null);
      setCacheDamagedNotice(true);
      setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: 'The local encrypted backup on this device is damaged.' } : cur);
      return;
    }
    const cachedKeys = cachedKeysVal.keys;
    const pending = !!cache.pending;

    // 2. Fetch fresh validated server vault_keys for the wrap-mismatch rule.
    const kv = await fetchVaultKeys(supabase, uid);
    if (epoch !== epochRef.current) return;
    if (!kv.ok) {
      setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: kv.offline ? 'Could not reach sync service. Retry.' : (kv.error || 'Could not verify vault keys') } : cur);
      return;
    }
    if (!kv.row) {
      setIncompleteRestore(null);
      handleRetryBoot();
      return;
    }
    const freshKeysVal = validateVaultKeysRow(kv.row, uid);
    if (!freshKeysVal.ok) {
      setIncompleteRestore(null);
      setBootError({ type: 'vault-unavailable', message: freshKeysVal.error });
      changePhase('unlock');
      return;
    }
    const freshKeys = freshKeysVal.keys;
    const wrapsMatch = keysWrapEqual(cachedKeys, freshKeys);
    const useKeys = wrapsMatch ? cachedKeys : freshKeys;

    // 3. Derive KEK from the appropriate row and unwrap DEK.
    const credErrMsg = credType === 'recovery' ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data';
    let dek = null;
    try {
      let raw;
      if (credType === 'recovery') {
        let norm;
        try { norm = normalizeRecoveryCode(cred); } catch { throw new Error('bad-cred'); }
        const kek = await deriveKek(norm, useKeys.recovery_salt, useKeys.iterations, useKeys.key_version);
        raw = await unwrapDek(useKeys.recovery_wrapped_dek, useKeys.recovery_nonce, kek, recoveryAad(uid, useKeys.key_version));
      } else {
        const kek = await deriveKek(cred, useKeys.salt, useKeys.iterations, useKeys.key_version);
        raw = await unwrapDek(useKeys.wrapped_dek, useKeys.wrapped_nonce, kek, dekAad(uid, useKeys.key_version));
      }
      try { dek = await importDekKey(raw); } finally { raw.fill(0); }
    } catch {
      if (epoch !== epochRef.current) return;
      setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: credErrMsg } : cur);
      return;
    }
    if (epoch !== epochRef.current) return;

    // 4. Decrypt cached snapshot at cached.version/AAD with the cache cap + validate.
    let newVault = null;
    try {
      const dec = await decryptVault(cache.nonce, cache.ciphertext, dek, vaultAad(uid, cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
      const val = validateVault(dec);
      if (!val.ok) throw new Error('invalid');
      newVault = val.vault;
    } catch {
      newVault = null;
    }
    if (epoch !== epochRef.current) return;
    if (!newVault) {
      if (!wrapsMatch) {
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, wrapMismatch: true, error: 'The vault keys changed on another device and this cached copy cannot be decrypted with them. Download the local copy with its cached credentials, or choose Migrate or Set up a new vault.' } : cur);
      } else {
        setCacheStatusAndRef('damaged', null);
        setCacheDamagedNotice(true);
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, damagedCopy: true, error: 'The cached copy is damaged and could not be decrypted or validated.' } : cur);
      }
      return;
    }

    const baseV = cache.baseVersion;
    const version = baseV + 1;
    const profile = normalizeProfilePrefs(cache.profile);
    const ownedLocalKeys = Array.isArray(cache.ownedLocalKeys) ? [...cache.ownedLocalKeys] : [];
    const priorRefs = [];
    const addPrior = (r) => {
      if (!r || !r.version || !r.nonce || !r.sha256) return;
      if (priorRefs.some((x) => refsEqualRef(x, r))) return;
      priorRefs.push({ version: r.version, nonce: r.nonce, sha256: r.sha256 });
    };
    if (pending) { addPrior(cache.lastSent); addPrior(cache.base); } else { addPrior(cache.base); }

    // 5. Budget check: fresh snapshot at cached.baseVersion + 1 with fresh nonce/AAD.
    let snap;
    try {
      snap = await encryptVault(newVault, dek, vaultAad(uid, version));
    } catch (e) {
      if (epoch !== epochRef.current) return;
      if (String(e?.message || '').includes('plaintext exceeds')) {
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, overLimit: { stage: 'plaintext', resume: 'insert', vault: newVault, keys: sessionRef.current.keys || freshKeys, baseVersion: baseV, base: cache.base || null, pending, priorRefs, dek, cached: cache, profileDirty: !!cache.profileDirty } } : cur);
      } else {
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: e?.message || 'Could not encrypt vault' } : cur);
      }
      return;
    }
    if (snap.ciphertext.length > MAX_CIPHERTEXT_CHARS) {
      setIncompleteRestore((cur) => cur ? { ...cur, busy: false, overLimit: { stage: 'ciphertext', resume: 'insert', vault: newVault, keys: sessionRef.current.keys || freshKeys, baseVersion: baseV, base: cache.base || null, pending, priorRefs, dek, cached: cache, profileDirty: !!cache.profileDirty } } : cur);
      return;
    }
    const snapshot = { version, nonce: snap.nonce, ciphertext: snap.ciphertext };
    const sentRef = { version, nonce: snap.nonce, sha256: await sha256Hex(snap.ciphertext) };
    if (epoch !== epochRef.current) return;
    const insertPrior = priorRefs.filter((r) => !refsEqualRef(r, sentRef));

    // 6. Set refs/lastSent and durable pending cache before the insert.
    sessionRef.current = { dekKey: dek, keys: freshKeys };
    vaultRef.current = newVault;
    baseVersionRef.current = baseV;
    baseRef.current = cache.base || null;
    lastSentRef.current = sentRef;
    pendingSnapshotRef.current = { ...snapshot, editSeq: editSeqRef.current, baseVersion: baseV };
    dirtyRef.current = pending;
    unsentRef.current = false;
    cleanSnapshotRef.current = pending ? null : { version: cache.version, nonce: cache.nonce, ciphertext: cache.ciphertext };
    ownedLocalKeysRef.current = ownedLocalKeys;
    profilePrefsRef.current = profile;
    profileDirtyRef.current = !!cache.profileDirty;
    writePendingCacheDoc(snapshot, { baseVersion: baseV, base: cache.base || null, lastSent: sentRef });

    const finishPending = (overlay, bV, bRef, lRef, snapObj) => {
      setIncompleteRestore(null);
      finishUnlocked({
        uid, vault: newVault, keysRow: sessionRef.current.keys || freshKeys, baseVersion: bV, base: bRef || null,
        cacheClean: null, profileDirty: !!cache.profileDirty, serverPrefs: profile, cache,
      });
      baseVersionRef.current = bV;
      baseRef.current = bRef || null;
      lastSentRef.current = lRef || null;
      pendingSnapshotRef.current = snapObj ? { ...snapObj, editSeq: editSeqRef.current, baseVersion: bV } : null;
      dirtyRef.current = !!snapObj;
      cleanSnapshotRef.current = null;
      setOverlayState(overlay);
    };
    const finishRestored = (bV, bRef, snapObj) => {
      setIncompleteRestore(null);
      finishUnlocked({
        uid, vault: newVault, keysRow: sessionRef.current.keys || freshKeys, baseVersion: bV, base: bRef,
        cacheClean: snapObj, profileDirty: !!cache.profileDirty, serverPrefs: profile, cache,
      });
    };

    const res = await insertVaultSnapshot(supabase, uid, baseV, snapshot, insertPrior, sessionRef.current);
    if (epoch !== epochRef.current) return;
    if (res.status === 'saved') {
      finishRestored(version, sentRef, snapshot);
      return;
    }
    if (res.status === 'prior_matched' && res.server) {
      const serverRef = res.server;
      baseVersionRef.current = serverRef.version;
      baseRef.current = serverRef;
      const v3 = serverRef.version + 1;
      let snap3 = null;
      let overStage = null;
      let encErr = null;
      try {
        snap3 = await encryptVault(newVault, dek, vaultAad(uid, v3));
      } catch (e) {
        if (String(e?.message || '').includes('plaintext exceeds')) overStage = 'plaintext';
        else encErr = e?.message || 'Could not encrypt vault';
      }
      if (epoch !== epochRef.current) return;
      if (encErr) {
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, error: encErr } : cur);
        return;
      }
      if (!overStage && snap3 && snap3.ciphertext.length > MAX_CIPHERTEXT_CHARS) overStage = 'ciphertext';
      if (overStage) {
        if (snap3) {
          lastSentRef.current = null;
          pendingSnapshotRef.current = { version: v3, nonce: snap3.nonce, ciphertext: snap3.ciphertext, editSeq: editSeqRef.current, baseVersion: serverRef.version, overLimit: true };
          writePendingCacheDoc({ version: v3, nonce: snap3.nonce, ciphertext: snap3.ciphertext }, { baseVersion: serverRef.version, base: serverRef, lastSent: null });
        } else {
          lastSentRef.current = null;
          pendingSnapshotRef.current = null;
        }
        setIncompleteRestore((cur) => cur ? { ...cur, busy: false, overLimit: { stage: overStage, resume: 'save', vault: newVault, keys: sessionRef.current.keys || freshKeys, baseVersion: serverRef.version, base: serverRef, pending: true, priorRefs: [], dek, cached: cache, profileDirty: !!cache.profileDirty } } : cur);
        return;
      }
      const snapshot3 = { version: v3, nonce: snap3.nonce, ciphertext: snap3.ciphertext };
      const ref3 = { version: v3, nonce: snap3.nonce, sha256: await sha256Hex(snap3.ciphertext) };
      if (epoch !== epochRef.current) return;
      lastSentRef.current = ref3;
      pendingSnapshotRef.current = { ...snapshot3, editSeq: editSeqRef.current, baseVersion: serverRef.version };
      dirtyRef.current = true;
      cleanSnapshotRef.current = null;
      writePendingCacheDoc(snapshot3, { baseVersion: serverRef.version, base: serverRef, lastSent: ref3 });
      const res3 = await saveVault(supabase, uid, serverRef.version, snapshot3, ref3, sessionRef.current);
      if (epoch !== epochRef.current) return;
      if (res3.status === 'saved') {
        finishRestored(v3, ref3, snapshot3);
      } else if (res3.status === 'conflict') {
        finishPending({ type: 'conflict', serverVersion: res3.serverVersion || v3 }, serverRef.version, serverRef, ref3, snapshot3);
      } else if (res3.status === 'missing') {
        finishPending({ type: 'missing' }, serverRef.version, serverRef, ref3, snapshot3);
      } else if (res3.status === 'rekeyed') {
        finishPending({ type: 'rekeyed' }, serverRef.version, serverRef, ref3, snapshot3);
      } else if (res3.status === 'terminal') {
        finishPending({ type: 'terminal', error: res3.error || 'Sync authorization failed' }, serverRef.version, serverRef, ref3, snapshot3);
      } else {
        if (res3.offline) setOfflineFlag(true);
        finishPending({ type: 'error', error: res3.error || 'Sync failed. Retry or sign out.', offline: !!res3.offline }, serverRef.version, serverRef, ref3, snapshot3);
      }
      return;
    }
    if (res.status === 'conflict') {
      finishPending({ type: 'conflict', serverVersion: res.serverVersion || version }, baseV, cache.base || null, sentRef, snapshot);
    } else if (res.status === 'missing') {
      finishPending({ type: 'missing' }, baseV, cache.base || null, sentRef, snapshot);
    } else if (res.status === 'rekeyed') {
      finishPending({ type: 'rekeyed' }, baseV, cache.base || null, sentRef, snapshot);
    } else if (res.status === 'terminal') {
      finishPending({ type: 'terminal', error: res.error || 'Sync authorization failed' }, baseV, cache.base || null, sentRef, snapshot);
    } else {
      if (res.offline) setOfflineFlag(true);
      finishPending({ type: 'error', error: res.offline ? 'Could not reach sync service. Retry.' : (res.error || 'Could not restore vault. Retry.'), offline: !!res.offline }, baseV, cache.base || null, sentRef, snapshot);
    }
  }, [changePhase, finishUnlocked, handleRetryBoot, incompleteRestore, keysWrapEqual, setOfflineFlag, setOverlayState, writePendingCacheDoc]);

  const handleOpenIncompleteOverLimit = useCallback(() => {
    const ov = incompleteRestore?.overLimit;
    if (!ov) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid) return;
    const cache = ov.cached;
    const keysRow = ov.keys;
    const pending = !!ov.pending;
    const intent = ov.resume === 'save'
      ? { mode: 'missing', keysRow, extraPriorRefs: ov.base ? [ov.base] : [], viaSave: true }
      : { mode: 'missing', keysRow, extraPriorRefs: ov.priorRefs || [], viaSave: false };
    sessionRef.current = { dekKey: ov.dek, keys: keysRow };
    vaultRef.current = ov.vault;
    ownedLocalKeysRef.current = Array.isArray(cache.ownedLocalKeys) ? [...cache.ownedLocalKeys] : [];
    profilePrefsRef.current = normalizeProfilePrefs(cache.profile);
    profileDirtyRef.current = !!cache.profileDirty;
    setIncompleteRestore(null);
    finishUnlocked({
      uid, vault: ov.vault, keysRow, baseVersion: ov.baseVersion, base: ov.base || null,
      cacheClean: null, profileDirty: !!cache.profileDirty,
      serverPrefs: normalizeProfilePrefs(cache.profile), cache,
    });
    baseVersionRef.current = ov.baseVersion;
    baseRef.current = ov.base || null;
    if (ov.resume === 'save') {
      lastSentRef.current = null;
      pendingSnapshotRef.current = null;
      dirtyRef.current = true;
      cleanSnapshotRef.current = null;
    } else if (pending) {
      lastSentRef.current = cache.lastSent || null;
      pendingSnapshotRef.current = { version: cache.version, nonce: cache.nonce, ciphertext: cache.ciphertext, editSeq: editSeqRef.current, baseVersion: cache.baseVersion, overLimit: true };
      dirtyRef.current = true;
      cleanSnapshotRef.current = null;
    } else {
      lastSentRef.current = null;
      pendingSnapshotRef.current = null;
      dirtyRef.current = false;
      cleanSnapshotRef.current = { version: cache.version, nonce: cache.nonce, ciphertext: cache.ciphertext };
    }
    overLimitIntentRef.current = intent;
    overLimitResumeRef.current = null;
    setOverLimitState({ type: 'over-limit', stage: ov.stage, intent });
    setOverlayState(null);
  }, [finishUnlocked, incompleteRestore, setOverlayState]);

  const reconcileKeysUpdate = async (uid, fields, expected, sentPayload) => {
    const kr = await fetchVaultKeys(supabase, uid);
    if (!kr.ok) return { status: 'error', error: kr.error || 'Could not verify vault keys' };
    if (!kr.row) return { status: 'missing-keys' };
    const v = validateVaultKeysRow(kr.row, uid);
    if (!v.ok) return { status: 'error', error: v.error || 'Vault unavailable' };
    const keys = v.keys;
    const equal = Object.keys(fields).every((k) => keys[k] === sentPayload[k]);
    if (equal && keys.wrap_seq === expected + 1) return { status: 'ok', keys };
    return { status: 'changed', keys };
  };

  const submitVaultKeysUpdate = async (uid, fields, expected) => {
    let res = await updateVaultKeys(supabase, uid, fields, expected);
    if (res.ok) return { status: 'ok', keys: res.keys };
    const transient = (r) => !!r && !r.ok && (r.conflict || r.offline || (typeof r.status === 'number' && r.status >= 500));
    if (res.invalidPayload || !transient(res)) return { status: 'error', error: res.error || 'Could not update vault keys' };
    if (!res.conflict) {
      // Ambiguous transport/5xx: retry the same payload and expected wrap_seq once.
      res = await updateVaultKeys(supabase, uid, fields, expected);
      if (res.ok) return { status: 'ok', keys: res.keys };
      if (res.invalidPayload || !transient(res)) return { status: 'error', error: res.error || 'Could not update vault keys' };
    }
    const rec = await reconcileKeysUpdate(uid, fields, expected, fields);
    if (rec.status === 'changed') return rec;
    return rec;
  };

  const unwrapSettingsCredential = async (uid, keys) => {
    const pass = settingsCurrentPass;
    const rec = settingsCurrentRecovery;
    if (!pass && !rec) throw new Error('Enter your current passphrase or recovery code');
    if (pass) {
      const kek = await deriveKek(pass, keys.salt, keys.iterations, keys.key_version);
      return await unwrapDek(keys.wrapped_dek, keys.wrapped_nonce, kek, dekAad(uid, keys.key_version));
    }
    const kek = await deriveKek(normalizeRecoveryCode(rec), keys.recovery_salt, keys.iterations, keys.key_version);
    return await unwrapDek(keys.recovery_wrapped_dek, keys.recovery_nonce, kek, recoveryAad(uid, keys.key_version));
  };

  const verifySettingsCredentialOnRow = async (uid, keys) => {
    try {
      const raw = await unwrapSettingsCredential(uid, keys);
      const cur = await exportDekBytes(sessionRef.current.dekKey);
      const same = bytesEqual(raw, cur);
      raw.fill(0); cur.fill(0);
      if (!same) return { ok: false, error: 'Vault keys changed on another device and no longer match this vault.' };
      return { ok: true };
    } catch {
      return { ok: false, error: settingsCurrentPass ? 'Wrong passphrase or damaged key data' : 'Wrong recovery code or damaged key data' };
    }
  };

  const loadApiKeys = useCallback(async () => {
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    setApiKeysBusy(true);
    setApiKeysError(null);
    const res = await listApiKeys(supabase, uid);
    setApiKeysBusy(false);
    if (!res.ok) {
      setApiKeysError(res.offline ? 'Could not reach sync service. Retry.' : (res.error || 'Could not load API keys'));
      return;
    }
    setApiKeys(res.keys);
  }, []);

  const openSecurityModal = useCallback(() => {
    setSecurityOpen(true);
    setSettingsError(null);
    setSettingsMsg(null);
    setAboutOpen(false);
    if (accountModeRef.current === 'regular') {
      setRevealedKey(null);
      setKeyCopied(false);
      setNewKeyName('');
      loadApiKeys();
    }
  }, [loadApiKeys]);

  const handleCreateApiKey = useCallback(async (e) => {
    e?.preventDefault?.();
    if (apiKeysBusy) return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase) return;
    const c = globalThis.crypto;
    if (!c || typeof c.getRandomValues !== 'function' || !c.subtle || typeof c.subtle.digest !== 'function') {
      setApiKeysError('API keys require Web Crypto support in this browser.');
      return;
    }
    setApiKeysBusy(true);
    setApiKeysError(null);
    let raw;
    let hash;
    try {
      const bytes = new Uint8Array(32);
      c.getRandomValues(bytes);
      raw = 'inv_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
      const hashBuf = await c.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      hash = Array.from(new Uint8Array(hashBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch {
      setApiKeysBusy(false);
      setApiKeysError('Could not generate API key');
      return;
    }
    const name = newKeyName.trim() || 'Untitled';
    const res = await createApiKey(supabase, uid, name, hash);
    setApiKeysBusy(false);
    if (!res.ok) {
      setApiKeysError(res.offline ? 'Could not reach sync service. Retry.' : (res.error || 'Could not create API key'));
      return;
    }
    setApiKeys((prev) => [...prev, res.key]);
    setRevealedKey(raw);
    setKeyCopied(false);
    setNewKeyName('');
  }, [apiKeysBusy, newKeyName]);

  const handleDeleteApiKey = useCallback(async (keyId) => {
    if (!supabase || apiKeysBusy) return;
    setApiKeysBusy(true);
    setApiKeysError(null);
    const res = await deleteApiKey(supabase, keyId);
    setApiKeysBusy(false);
    if (!res.ok) {
      setApiKeysError(res.offline ? 'Could not reach sync service. Retry.' : (res.error || 'Could not delete API key'));
      return;
    }
    setApiKeys((prev) => prev.filter((k) => k.id !== keyId));
  }, [apiKeysBusy]);

  const copyRevealedKey = useCallback(async () => {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey);
      setKeyCopied(true);
      setTimeout(() => setKeyCopied(false), 2000);
    } catch {
      setApiKeysError('Could not copy the key to the clipboard');
    }
  }, [revealedKey]);

  const handleStartSecretMigration = useCallback(async () => {
    if (settingsBusy || accountModeRef.current !== 'regular') return;
    if (!window.confirm('Migrate to a secret account? Your portfolio will be encrypted end-to-end and all existing API keys will be deleted.')) return;
    setSettingsBusy(true);
    setSettingsError(null);
    setSettingsMsg(null);
    if (dirtyRef.current || unsentRef.current) {
      lastAttemptRef.current = 0;
      try {
        await raceWithTimeout(Promise.resolve(runSaveAttemptRef.current?.()), 10000);
      } catch { /* checked via dirty flags */ }
      if (dirtyRef.current || unsentRef.current) {
        setSettingsBusy(false);
        setSettingsError('Unsaved changes could not be saved. Check your connection and retry.');
        return;
      }
    }
    const keepUserObj = userRef.current;
    const savedProfile = normalizeProfilePrefs(clientProfileRef.current || profilePrefsRef.current);
    resetSensitiveState({ keepUser: true, keepPrefs: true });
    clientProfileRef.current = savedProfile;
    profilePrefsRef.current = savedProfile;
    userRef.current = keepUserObj;
    setUser(keepUserObj);
    setSettingsBusy(false);
    setSecurityOpen(false);
    changePhase('migration');
  }, [changePhase, resetSensitiveState, settingsBusy]);

  const handleStartRegularMigration = useCallback(async () => {
    if (settingsBusy || accountModeRef.current !== 'secret') return;
    const uid = userIdRef.current || userRef.current?.id;
    if (!uid || !supabase || !vaultRef.current || !sessionRef.current.dekKey || !sessionRef.current.keys) return;
    if (!window.confirm('Migrate to a regular account? Your portfolio will be decrypted and stored on the server without end-to-end encryption. Your passphrase and recovery code will stop protecting it, and API keys will become available.')) return;
    setSettingsBusy(true);
    setSettingsError(null);
    setSettingsMsg(null);
    try {
      // Wait for any in-flight save to settle before touching vault rows.
      if (inFlightRef.current || syncingRef.current) {
        const deadline = Date.now() + 10000;
        while ((inFlightRef.current || syncingRef.current) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (inFlightRef.current || syncingRef.current) {
          setSettingsError('A save is still in progress. Try again.');
          return;
        }
      }
      if (dirtyRef.current || unsentRef.current) {
        lastAttemptRef.current = 0;
        try {
          await raceWithTimeout(Promise.resolve(runSaveAttemptRef.current?.()), 10000);
        } catch { /* checked via flags */ }
        if (dirtyRef.current || unsentRef.current) {
          setSettingsError('Unsaved changes could not be saved. Check your connection and retry.');
          return;
        }
      }
      const vaultCheck = validateVault(vaultRef.current);
      const keysRow = sessionRef.current.keys;
      if (!vaultCheck.ok) {
        setSettingsError(vaultCheck.error || 'Could not read vault');
        return;
      }
      const vaultDoc = vaultCheck.vault;
      const prefsNow = uiPrefsRef.current || {};
      const viewStatesNow = currentViewStates();
      const markerStates = {
        ...(prefsNow.viewStates && typeof prefsNow.viewStates === 'object' ? prefsNow.viewStates : {}),
        ...viewStatesNow,
        activePortfolioId: prefsNow.activePortfolioId ?? activePidRef.current ?? null,
        checkedPortfolioIds: Array.isArray(prefsNow.checkedPortfolioIds)
          ? prefsNow.checkedPortfolioIds
          : [...checkedIdsRef.current],
      };
      const seedPrefs = {
        viewStates: { ...viewStatesNow },
        activePortfolioId: markerStates.activePortfolioId,
        checkedPortfolioIds: markerStates.checkedPortfolioIds,
      };
      clearSyncTimers();
      syncingRef.current = true;
      const delKeys = await deleteVaultKeysRow(supabase, uid);
      if (!delKeys.ok) {
        setSettingsError(delKeys.offline ? 'Could not reach sync service. Check your connection and retry.' : (delKeys.error || 'Could not start migration'));
        return;
      }
      const synced = await syncRegularVault(supabase, uid, vaultDoc);
      let failed = synced.ok ? null : synced;
      if (!failed) {
        const marker = await setRegularModeMarker(supabase, uid, markerStates);
        if (!marker.ok) failed = marker;
      }
      if (!failed) {
        const delVault = await deleteVaultRow(supabase, uid);
        if (!delVault.ok) failed = delVault;
      }
      if (failed) {
        const cleanup = await cleanupAfterMigration(supabase, uid);
        const restored = await restoreVaultKeysRow(supabase, uid, keysRow);
        if (restored.ok && cleanup.ok) {
          setSettingsError(failed.offline ? 'Could not reach sync service. Vault restored; check your connection and retry.' : `${failed.error || 'Migration failed'}. Vault restored.`);
        } else {
          setSettingsError('Migration failed and the vault could not be fully restored. Retry, or download the local encrypted copy before signing out.');
        }
        return;
      }
      clearVaultCache(uid);
      setCacheStatusAndRef('absent', null);
      setCacheDamagedNotice(false);
      finishRegularUnlocked({
        uid,
        vault: vaultDoc,
        profile: normalizeProfilePrefs(clientProfileRef.current || profilePrefsRef.current),
        seedUiPrefs: seedPrefs,
      });
      setSecurityOpen(false);
    } finally {
      syncingRef.current = false;
      setSettingsBusy(false);
    }
  }, [clearSyncTimers, currentViewStates, finishRegularUnlocked, settingsBusy]);

  const handleChangePassphrase = useCallback(async () => {
    if (settingsBusy) return;
    const uid = userIdRef.current;
    let keysNow = sessionRef.current.keys;
    if (!uid || !keysNow) return;
    const check = validateNewPassphrase(settingsNewPass, settingsNewConfirm);
    if (!check.ok) { setSettingsError(check.error); return; }
    setSettingsBusy(true); setSettingsError(null); setSettingsMsg(null);
    try {
      let raw;
      try {
        raw = await unwrapSettingsCredential(uid, keysNow);
      } catch (e) {
        setSettingsError(e?.message?.includes('Enter your current') ? e.message : (settingsCurrentPass ? 'Wrong passphrase or damaged key data' : 'Wrong recovery code or damaged key data'));
        return;
      }
      const salt = randB64(16);
      const kekNew = await deriveKek(check.normalized, salt, keysNow.iterations, keysNow.key_version);
      const wrapped = await wrapDek(raw, kekNew, dekAad(uid, keysNow.key_version));
      raw.fill(0);
      const fields = { salt, wrapped_dek: wrapped.wrapped, wrapped_nonce: wrapped.nonce };
      let updatedKeys = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const rec = await submitVaultKeysUpdate(uid, fields, keysNow.wrap_seq);
        if (rec.status === 'ok') { updatedKeys = rec.keys; break; }
        if (rec.status === 'missing-keys') { setOverlayState({ type: 'missing-keys' }); return; }
        if (rec.status === 'error') { setSettingsError(rec.error || 'Could not verify vault keys'); return; }
        if (rec.status === 'changed') {
          const ver = await verifySettingsCredentialOnRow(uid, rec.keys);
          if (!ver.ok) { setSettingsError(ver.error || 'Vault keys changed on another device. Verify your current credential and try again.'); return; }
          keysNow = rec.keys;
          sessionRef.current.keys = rec.keys;
          refreshCachedKeys(rec.keys);
          continue;
        }
        setSettingsError('Could not update passphrase');
        return;
      }
      if (!updatedKeys) { setSettingsError('Vault keys changed on another device. Check your current passphrase and try again.'); return; }
      sessionRef.current.keys = updatedKeys;
      refreshCachedKeys(updatedKeys);
      setSettingsCurrentPass(''); setSettingsCurrentRecovery(''); setSettingsNewPass(''); setSettingsNewConfirm('');
      setSettingsMsg('Passphrase changed. Old passphrases may still unlock offline copies already cached on other devices.');
    } catch (e) {
      setSettingsError(e?.message || 'Could not change passphrase');
    } finally {
      setSettingsBusy(false);
    }
  }, [settingsBusy, settingsCurrentPass, settingsCurrentRecovery, settingsNewPass, settingsNewConfirm, refreshCachedKeys, setOverlayState]);

  const verifyCurrentCredential = useCallback(async () => {
    const uid = userIdRef.current;
    const keys = sessionRef.current.keys;
    if (!uid || !keys) return { ok: false, error: 'Vault is locked' };
    const pass = settingsCurrentPass;
    const rec = settingsCurrentRecovery;
    if (!pass && !rec) return { ok: false, error: 'Enter your current passphrase or recovery code' };
    try {
      if (pass) {
        const kek = await deriveKek(pass, keys.salt, keys.iterations, keys.key_version);
        const raw = await unwrapDek(keys.wrapped_dek, keys.wrapped_nonce, kek, dekAad(uid, keys.key_version));
        raw.fill(0);
      } else {
        const kek = await deriveKek(normalizeRecoveryCode(rec), keys.recovery_salt, keys.iterations, keys.key_version);
        const raw = await unwrapDek(keys.recovery_wrapped_dek, keys.recovery_nonce, kek, recoveryAad(uid, keys.key_version));
        raw.fill(0);
      }
      return { ok: true };
    } catch {
      return { ok: false, error: rec && !pass ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data' };
    }
  }, [settingsCurrentPass, settingsCurrentRecovery]);

  const handleGenerateNewRecovery = useCallback(async () => {
    if (settingsBusy) return;
    setSettingsError(null); setSettingsMsg(null);
    const v = await verifyCurrentCredential();
    if (!v.ok) { setSettingsError(v.error); return; }
    setSettingsRecoveryDraft(generateRecoveryCode());
    setSettingsRecoveryReentry('');
  }, [settingsBusy, verifyCurrentCredential]);

  const handleSaveNewRecovery = useCallback(async () => {
    if (settingsBusy || !sessionRef.current.keys || !settingsRecoveryDraft) return;
    const uid = userIdRef.current;
    let keysNow = sessionRef.current.keys;
    let reentry;
    try { reentry = normalizeRecoveryCode(settingsRecoveryReentry || ''); }
    catch { setSettingsError('Invalid recovery code'); return; }
    if (reentry !== settingsRecoveryDraft) { setSettingsError('Recovery code does not match'); return; }
    if (!uid || !keysNow) return;
    setSettingsBusy(true); setSettingsError(null); setSettingsMsg(null);
    try {
      const raw = await exportDekBytes(sessionRef.current.dekKey);
      const recoverySalt = randB64(16);
      const recKek = await deriveKek(settingsRecoveryDraft, recoverySalt, keysNow.iterations, keysNow.key_version);
      const wrapped = await wrapDek(raw, recKek, recoveryAad(uid, keysNow.key_version));
      raw.fill(0);
      const fields = { recovery_salt: recoverySalt, recovery_wrapped_dek: wrapped.wrapped, recovery_nonce: wrapped.nonce };
      let updatedKeys = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const rec = await submitVaultKeysUpdate(uid, fields, keysNow.wrap_seq);
        if (rec.status === 'ok') { updatedKeys = rec.keys; break; }
        if (rec.status === 'missing-keys') { setOverlayState({ type: 'missing-keys' }); return; }
        if (rec.status === 'error') { setSettingsError(rec.error || 'Could not verify vault keys'); return; }
        if (rec.status === 'changed') {
          const ver = await verifySettingsCredentialOnRow(uid, rec.keys);
          if (!ver.ok) { setSettingsError(ver.error || 'Vault keys changed on another device. Verify your credential and try again.'); return; }
          keysNow = rec.keys;
          sessionRef.current.keys = rec.keys;
          refreshCachedKeys(rec.keys);
          continue;
        }
        setSettingsError('Could not update recovery code');
        return;
      }
      if (!updatedKeys) { setSettingsError('Vault keys changed on another device. Verify your credential and try again.'); return; }
      sessionRef.current.keys = updatedKeys;
      refreshCachedKeys(updatedKeys);
      setSettingsRecoveryDraft(null);
      setSettingsRecoveryReentry('');
      setSettingsCurrentPass('');
      setSettingsCurrentRecovery('');
      setSettingsMsg('Recovery code updated. The old recovery code no longer works.');
    } catch (e) {
      setSettingsError(e?.message || 'Could not update recovery code');
    } finally {
      setSettingsBusy(false);
    }
  }, [settingsBusy, settingsCurrentPass, settingsCurrentRecovery, settingsRecoveryDraft, settingsRecoveryReentry, refreshCachedKeys, setOverlayState]);

  // Forced reset flow after recovery unlock
  const handleForceResetContinue = useCallback(() => {
    if (forceBusy) return;
    const check = validateNewPassphrase(forcePass, forceConfirm);
    if (!check.ok) { setForceError(check.error); return; }
    setForceError(null);
    setForceRecoveryNew(generateRecoveryCode());
    setForceRecoveryInput('');
    setForceStep('recovery');
  }, [forceBusy, forcePass, forceConfirm]);

  const handleForceResetSubmit = useCallback(async () => {
    if (forceBusy) return;
    const pending = forceResetPending;
    const fr = forceResetRef.current;
    if (!pending || !fr) return;
    const uid = userIdRef.current;
    const dek = pending.dek || sessionRef.current.dekKey;
    const keysRow = pending.keysRow || sessionRef.current.keys;
    if (!uid || !dek || !keysRow) return;
    const check = validateNewPassphrase(forcePass, forceConfirm);
    if (!check.ok) { setForceError(check.error); return; }
    let recNorm;
    try { recNorm = normalizeRecoveryCode(forceRecoveryInput || ''); }
    catch { setForceError('Invalid recovery code'); return; }
    if (!forceRecoveryNew || recNorm !== forceRecoveryNew) { setForceError('Recovery code does not match'); return; }
    setForceBusy(true); setForceError(null);

    const completeAfterKeysWritten = async (updatedKeys, fallbackDek) => {
      try {
        const vr = await fetchVault(supabase, uid);
        if (!vr.ok) {
          forceSendRef.current = true;
          setForceError(vr.offline ? 'Could not reach sync service. Retry to continue.' : (vr.error || 'Could not reach sync service'));
          return;
        }
        if (!vr.row) {
          forceKeysWrittenRef.current = null;
          forceSendRef.current = null;
          const baseArgs = (pending && pending.args) || {};
          const vaultForMissing = baseArgs.vault || vaultRef.current;
          if (!vaultForMissing) { setForceError('Vault data is missing'); return; }
          forceResetRef.current = null;
          setForceResetPending(null);
          setForcePass(''); setForceConfirm(''); setForceRecoveryNew(null); setForceRecoveryInput(''); setForceStep('passphrase');
          finishUnlocked({
            uid, vault: vaultForMissing, keysRow: updatedKeys,
            baseVersion: baseArgs.baseVersion ?? baseVersionRef.current,
            base: baseArgs.base ?? baseRef.current,
            cacheClean: null, profileDirty: false,
            serverPrefs: clientProfileRef.current || { dark_mode: false, display_currency: 'EUR' },
            cache: cacheRef.current,
          });
          setOverlayState({ type: 'missing' });
          return;
        }
        let dec;
        try {
          dec = await decryptVault(vr.row.nonce, vr.row.ciphertext, sessionRef.current.dekKey || fallbackDek, vaultAad(uid, vr.row.version));
        } catch { setForceError('Server vault could not be decrypted'); return; }
        const val = validateVault(dec);
        if (!val.ok) { setForceError(val.error || 'Invalid vault'); return; }
        const ref = { version: vr.row.version, nonce: vr.row.nonce, sha256: await sha256Hex(vr.row.ciphertext) };
        const cleanSnap = { version: vr.row.version, nonce: vr.row.nonce, ciphertext: vr.row.ciphertext };
        forceResetRef.current = null;
        forceKeysWrittenRef.current = null;
        forceSendRef.current = null;
        setForceResetPending(null);
        setForcePass(''); setForceConfirm(''); setForceRecoveryNew(null); setForceRecoveryInput(''); setForceStep('passphrase');
        finishUnlocked({
          uid, vault: val.vault, keysRow: updatedKeys, baseVersion: vr.row.version,
          base: ref, cacheClean: cleanSnap, profileDirty: false,
          serverPrefs: clientProfileRef.current || { dark_mode: false, display_currency: 'EUR' },
          cache: cacheRef.current,
        });
      } catch (e) {
        setForceError(e?.message || 'Could not complete reset');
      }
    };

    try {
      if (forceKeysWrittenRef.current) {
        await completeAfterKeysWritten(sessionRef.current.keys || keysRow, dek);
        return;
      }
      const raw = await exportDekBytes(dek);
      const salt = randB64(16);
      const recoverySalt = randB64(16);
      const passKek = await deriveKek(check.normalized, salt, keysRow.iterations, keysRow.key_version);
      const passWrap = await wrapDek(raw, passKek, dekAad(uid, keysRow.key_version));
      const recKek = await deriveKek(recNorm, recoverySalt, keysRow.iterations, keysRow.key_version);
      const recWrap = await wrapDek(raw, recKek, recoveryAad(uid, keysRow.key_version));
      raw.fill(0);
      const fields = {
        salt,
        wrapped_dek: passWrap.wrapped,
        wrapped_nonce: passWrap.nonce,
        recovery_salt: recoverySalt,
        recovery_wrapped_dek: recWrap.wrapped,
        recovery_nonce: recWrap.nonce,
      };
      const expected = keysRow.wrap_seq;
      const rec = await submitVaultKeysUpdate(uid, fields, expected);
      let updatedKeys = null;
      if (rec.status === 'ok') updatedKeys = rec.keys;
      else if (rec.status === 'missing-keys') { setOverlayState({ type: 'missing-keys' }); return; }
      else if (rec.status === 'error') { setForceError(rec.error || 'Could not verify vault keys'); return; }
      else {
        try {
          const nk = rec.keys;
          const kek = await deriveKek(normalizeRecoveryCode(unlockRecovery), nk.recovery_salt, nk.iterations, nk.key_version);
          const rawKey = await unwrapDek(nk.recovery_wrapped_dek, nk.recovery_nonce, kek, recoveryAad(uid, nk.key_version));
          let newDek;
          try { newDek = await importDekKey(rawKey); } finally { rawKey.fill(0); }
          forceResetRef.current.keysRow = nk;
          setForceResetPending((prev) => prev ? { ...prev, keysRow: nk, dek: newDek } : prev);
          sessionRef.current.keys = nk;
          sessionRef.current.dekKey = newDek;
          setForceError('Vault keys changed on another device. Confirm your new passphrase and recovery code again.');
        } catch {
          setForceError('Vault keys changed on another device and your recovery code no longer validates.');
        }
        return;
      }
      sessionRef.current.keys = updatedKeys;
      refreshCachedKeys(updatedKeys);
      forceKeysWrittenRef.current = true;
      forceResetRef.current.keysRow = updatedKeys;
      setForceResetPending((prev) => prev ? { ...prev, keysRow: updatedKeys } : prev);
      await completeAfterKeysWritten(updatedKeys, dek);
    } catch (e) {
      setForceError(e?.message || 'Could not complete reset');
    } finally {
      setForceBusy(false);
    }
  }, [forceBusy, forceResetPending, forcePass, forceConfirm, forceRecoveryNew, forceRecoveryInput, refreshCachedKeys, finishUnlocked, setOverlayState]);

  const handleOverLimitClose = useCallback(() => {
    const ov = overlayRef.current;
    if (ov && ov.type === 'over-limit' && ov.intent) overLimitResumeRef.current = ov.intent;
    setOverlayState(null);
  }, [setOverlayState]);

  const handleCleanupLeftover = useCallback(async () => {
    const uid = userIdRef.current;
    if (!uid) return;
    const res = await cleanupAfterMigration(supabase, uid);
    if (res.ok) setLeftoverInfo(null);
    else {
      setLeftoverInfo({ kind: 'loading' });
      await checkLeftovers(uid);
    }
  }, [checkLeftovers]);

  const handleGuestDiscardDamaged = useCallback(() => {
    const ok = window.confirm('This deletes the unreadable local data permanently; have you downloaded a copy?');
    if (!ok) return;
    try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
    guestStoreDamagedRef.current = false;
    guestRawRef.current = null;
    guestWriteArmedRef.current = true;
    setGuestDamaged(false);
    setTransactions([]); setSelectedAssets({}); setHiddenAssets(new Set());
    guestStateRef.current = { transactions: [], selectedAssets: {}, hiddenAssets: new Set(), displayCurrency: 'EUR', viewStates: defaultViewStates(), colorIdx: 0 };
  }, []);

  const handleCredModalSubmit = useCallback(async () => {
    const m = credModal;
    if (!m) return;
    const uid = userIdRef.current || userRef.current?.id;
    const credType = m.credType || 'passphrase';
    const cred = m.cred || '';
    if (m.mode === 'download') {
      await handleCachedDownload(credType, cred);
      return;
    }
    if (m.mode === 'recreate-cred') {
      const uidC = uid;
      if (!uidC) return;
      let keysVal;
      try {
        const kv = await fetchVaultKeys(supabase, uidC);
        if (!kv.ok) {
          setCredModal((cur) => cur ? { ...cur, error: kv.offline ? 'Could not reach sync service. Retry.' : (kv.error || 'Could not verify vault keys') } : cur);
          return;
        }
        if (!kv.row) { setOverlayState({ type: 'missing-keys' }); setCredModal(null); return; }
        keysVal = validateVaultKeysRow(kv.row, uidC);
        if (!keysVal.ok) {
          setOverlayState({ type: 'vault-unavailable', error: keysVal.error });
          setCredModal(null);
          return;
        }
      } catch {
        setCredModal((cur) => cur ? { ...cur, error: 'Could not reach sync service. Retry.' } : cur);
        return;
      }
      try {
        const k = keysVal.keys;
        const kek = credType === 'recovery'
          ? await deriveKek(normalizeRecoveryCode(cred), k.recovery_salt, k.iterations, k.key_version)
          : await deriveKek(cred, k.salt, k.iterations, k.key_version);
        const raw = credType === 'recovery'
          ? await unwrapDek(k.recovery_wrapped_dek, k.recovery_nonce, kek, recoveryAad(uidC, k.key_version))
          : await unwrapDek(k.wrapped_dek, k.wrapped_nonce, kek, dekAad(uidC, k.key_version));
        const dek = await importDekKey(raw);
        raw.fill(0);
        // If a cached copy exists and decrypts with this DEK, prefer its vault contents.
        const cacheRes = readVaultCache(uidC);
        if (cacheRes.status === 'ok') {
          try {
            const dec = await decryptVault(cacheRes.cache.nonce, cacheRes.cache.ciphertext, dek, vaultAad(uidC, cacheRes.cache.version), { maxCiphertextChars: MAX_CACHE_CIPHERTEXT_CHARS });
            const val = validateVault(dec);
            if (val.ok) vaultRef.current = val.vault;
          } catch { /* cache belongs to a different DEK; keep in-memory vault */ }
        }
        sessionRef.current = { dekKey: dek, keys: k };
        refreshCachedKeys(k);
        const vrCheck = await fetchVault(supabase, uidC);
        if (vrCheck.ok && vrCheck.row) {
          try {
            const dec2 = await decryptVault(vrCheck.row.nonce, vrCheck.row.ciphertext, dek, vaultAad(uidC, vrCheck.row.version));
            if (!validateVault(dec2).ok) throw new Error('invalid');
          } catch {
            setOverlayState({ type: 'rekeyed' });
            setCredModal(null);
            return;
          }
        }
        await recreateWithKeys(uidC, k);
        setCredModal(null);
      } catch (e) {
        const msg = e?.message === 'Invalid recovery code'
          ? 'Invalid recovery code'
          : (credType === 'recovery' ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data');
        setCredModal((cur) => cur ? { ...cur, error: msg } : cur);
      }
    }
  }, [credModal, handleCachedDownload, recreateWithKeys, refreshCachedKeys, setOverlayState]);

  const renderCredModal = () => (credModal ? (

        <div className="fixed inset-0 z-[85] flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm overflow-y-auto" role="dialog" aria-modal="true" aria-label={credModal.mode === 'recreate-cred' ? 'Confirm vault credentials' : 'Download local copy'}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-sm mx-4 p-6 space-y-4 mb-8 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600">
                {credModal.mode === 'recreate-cred' ? 'Confirm vault credentials' : credModal.downloaded ? 'Local copy downloaded' : 'Download local copy'}
              </h3>
              <button onClick={() => setCredModal(null)} aria-label="Close" className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1"><X className="w-5 h-5" /></button>
            </div>
            {credModal.downloaded ? (
              <>
                <p className="text-xs text-slate-500 dark:text-slate-400">Your decrypted local backup has been downloaded as JSON.</p>
                <button onClick={() => setCredModal(null)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-bold">Stay</button>
                {credModal.stage === 'cache-mismatch' && (
                  <button onClick={handleCacheDiscardContinue} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Discard local copy and continue with server copy</button>
                )}
              </>
            ) : (
              <>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {credModal.mode === 'recreate-cred'
                    ? 'The server vault keys changed on another device. Re-enter a current credential to verify the new keys before recreating the cloud copy from this device.'
                    : 'Enter the passphrase or recovery code for this cached copy to decrypt and download it.'}
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    aria-pressed={(credModal.credType || 'passphrase') === 'passphrase'}
                    onClick={() => setCredModal((m) => m ? { ...m, credType: 'passphrase', cred: '', error: null } : m)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${(credModal.credType || 'passphrase') === 'passphrase' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500'}`}
                  >Passphrase</button>
                  <button
                    type="button"
                    aria-pressed={credModal.credType === 'recovery'}
                    onClick={() => setCredModal((m) => m ? { ...m, credType: 'recovery', cred: '', error: null } : m)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${credModal.credType === 'recovery' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500'}`}
                  >Recovery code</button>
                </div>
                {(credModal.credType || 'passphrase') === 'passphrase' ? (
                  <input
                    type="password"
                    autoFocus
                    autoComplete="current-password"
                    aria-label="Passphrase for this cached copy"
                    value={credModal.cred || ''}
                    onChange={(e) => setCredModal((m) => m ? { ...m, cred: e.target.value, error: null } : m)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (credModal.cred || '').trim()) handleCredModalSubmit(); }}
                    placeholder="Passphrase"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                  />
                ) : (
                  <input
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="Recovery code for this cached copy"
                    value={credModal.cred || ''}
                    onChange={(e) => setCredModal((m) => m ? { ...m, cred: e.target.value, error: null } : m)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (credModal.cred || '').trim()) handleCredModalSubmit(); }}
                    placeholder="Recovery code"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-blue-500"
                  />
                )}
                {credModal.error && <p role="alert" className="text-xs font-bold text-rose-500">{credModal.error}</p>}
                <button
                  onClick={handleCredModalSubmit}
                  disabled={!(credModal.cred || '').trim()}
                  className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold disabled:opacity-40"
                >
                  {credModal.mode === 'recreate-cred' ? 'Verify and recreate' : 'Download local copy'}
                </button>
                {credModal.mode !== 'recreate-cred' && credModal.stage === 'cache-mismatch' && (
                  <button onClick={handleCacheDiscardContinue} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Discard local copy</button>
                )}
              </>
            )}
          </div>
        </div>

  ) : null);

  const renderAuthFrame = (title, children) => (
    <div className={`min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans p-4 md:p-8 flex items-center justify-center${dark ? ' dark' : ''}`}>
      <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl shadow-xl border border-slate-200 dark:border-slate-700 p-5 sm:p-6 space-y-5 max-h-[calc(100vh-2rem)] overflow-y-auto">
        <div className="flex items-center gap-3">
          <div className="bg-blue-600 p-2 rounded-xl">
            <ShieldCheck className="text-white w-5 h-5" />
          </div>
          <h1 className="text-lg font-black tracking-tight">{title}</h1>
        </div>
        {children}
        {renderCredModal()}
      </div>
    </div>
  );

  const setupMirrorsList = (st) => {
    const okMirrors = (st.mirrors || []).filter((m) => m.status === 'ok');
    const uncheckedDeleteKeys = [
      ...okMirrors.filter((m) => !m.checked).map((m) => m.key),
      ...(st.guestStatus === 'ok' && !st.guestChecked ? ['investo-portfolio'] : []),
    ];
    const hasAnyLocal = okMirrors.length > 0 || (st.mirrors || []).some((m) => m.status !== 'ok')
      || st.guestStatus === 'ok' || st.guestStatus === 'unreadable';
    return (
      <div className="space-y-2">
        <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
          Local unencrypted data on this browser — may belong to another account or an earlier sign-in
        </p>
        {!hasAnyLocal && <p className="text-xs text-slate-400">No local data found.</p>}
        {(st.mirrors || []).map((m) => {
          if (m.matching && m.diff) {
            const d = m.diff;
            return (
              <div key={m.key} className="text-xs bg-slate-50 dark:bg-slate-800 rounded-xl p-2.5 space-y-1.5">
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={!!m.checked}
                    onChange={(e) => setSetupState((prev) => ({
                      ...prev,
                      mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, checked: e.target.checked } : x),
                    }))}
                    className="mt-0.5"
                  />
                  <span className="flex-1 break-all">
                    <span className="font-bold block">Local mirror for legacy portfolio {String(m.pid).slice(0, 8)} — local differences</span>
                    <span className="text-slate-400">Mirrors are snapshots of the active portfolio written only when exactly one portfolio was checked; they carry no per-transaction portfolioId and may be older than cloud data.</span>
                  </span>
                </label>
                <div className="pl-6 space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={!!m.optPrice} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, optPrice: e.target.checked } : x) }))} className="mt-0.5" />
                    <span>Include {d.priceOverrides?.length || 0} local price override{d.priceOverrides?.length === 1 ? '' : 's'} (default include)</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={!!m.optLocalTx} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, optLocalTx: e.target.checked } : x) }))} className="mt-0.5" />
                    <span>Include {d.localOnlyTransactions?.length || 0} local-only transaction{d.localOnlyTransactions?.length === 1 ? '' : 's'} — present on this device, absent in the cloud — may have been deleted elsewhere or be older (default unchecked)</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={!!m.optLocalAssets} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, optLocalAssets: e.target.checked } : x) }))} className="mt-0.5" />
                    <span>Include {d.localOnlyAssets?.length || 0} local-only asset{d.localOnlyAssets?.length === 1 ? '' : 's'} — present on this device, absent in the cloud — may have been deleted elsewhere or be older (default unchecked)</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={!!m.optChangedTx} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, optChangedTx: e.target.checked } : x) }))} className="mt-0.5" />
                    <span>Use local version for {d.changedTransactions?.length || 0} changed transaction{d.changedTransactions?.length === 1 ? '' : 's'} (default keep cloud; the local copy may be older)</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" checked={!!m.optChangedAssets} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, optChangedAssets: e.target.checked } : x) }))} className="mt-0.5" />
                    <span>Use local asset details for {d.changedAssets?.length || 0} changed asset{d.changedAssets?.length === 1 ? '' : 's'} (default keep cloud)</span>
                  </label>
                  <p>{d.localOnlyTransactions?.length || 0} local-only transactions · {d.changedTransactions?.length || 0} changed · {d.priceOverrides?.length || 0} price overrides · {d.localOnlyAssets?.length || 0} local-only assets · {d.changedAssets?.length || 0} changed assets. Missing legacy transactions are retained; local copy may be older than cloud data.</p>
                </div>
              </div>
            );
          }
          if (m.status !== 'ok') {
            return (
              <div key={m.key} className="text-xs bg-slate-50 dark:bg-slate-800 rounded-xl p-2.5 space-y-1.5">
                <div className="flex items-start gap-2">
                  <input type="checkbox" disabled className="mt-0.5" />
                  <span className="flex-1 break-all">
                    <span className="font-bold block">{m.key}</span>
                    <span className="text-slate-400">unreadable — can only be deleted{m.error ? ` (${m.error})` : ''}</span>
                  </span>
                </div>
                {m.raw != null && (
                  <button
                    onClick={() => downloadTextFile(`${m.key}-raw.txt`, m.raw, 'text/plain')}
                    className="ml-6 text-[11px] font-bold text-slate-500 hover:text-slate-700 underline"
                  >Download local copy</button>
                )}
                <label className="flex items-start gap-2 pl-6 text-[11px] text-slate-500 dark:text-slate-400">
                  <input type="checkbox" checked={!!m.deleteChecked} onChange={(e) => setSetupState((prev) => ({ ...prev, mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, deleteChecked: e.target.checked } : x) }))} className="mt-0.5" />
                  <span>Delete {m.key} after success (explicit confirmation)</span>
                </label>
              </div>
            );
          }
          return (
            <label key={m.key} className="flex items-start gap-2 text-xs bg-slate-50 dark:bg-slate-800 rounded-xl p-2.5">
              <input
                type="checkbox"
                checked={!!m.checked}
                onChange={(e) => setSetupState((prev) => ({
                  ...prev,
                  mirrors: prev.mirrors.map((x) => x.key === m.key ? { ...x, checked: e.target.checked } : x),
                }))}
                className="mt-0.5"
              />
              <span className="flex-1 break-all">
                <span className="font-bold block">{m.key}</span>
                <span className="text-slate-400">
                  {`${(m.data?.transactions || []).length} transactions — ${(m.data?.selectedAssets ? Object.keys(m.data.selectedAssets).length : 0)} assets${st.kind === 'migration' ? ' · non-matching mirror, default unchecked, importable; may belong to another account' : ' · imported as an extra portfolio; may belong to another account'}`}
                  {(m.previewDropped || 0) > 0 ? ` · ${m.previewDropped} invalid row${m.previewDropped === 1 ? '' : 's'} will be dropped` : ''}
                </span>
              </span>
            </label>
          );
        })}
        {st.guestStatus === 'unreadable' ? (
          <div className="text-xs bg-slate-50 dark:bg-slate-800 rounded-xl p-2.5 space-y-1.5">
            <div className="flex items-start gap-2">
              <input type="checkbox" disabled className="mt-0.5" />
              <span className="flex-1">
                <span className="font-bold block">Guest portfolio in this browser (investo-portfolio)</span>
                <span className="text-slate-400">unreadable — can only be deleted</span>
              </span>
            </div>
            <button
              onClick={() => downloadTextFile('investo-guest-raw.txt', st.guestRaw ?? '', 'text/plain')}
              className="ml-6 text-[11px] font-bold text-slate-500 hover:text-slate-700 underline"
            >Download local copy</button>
            <label className="flex items-start gap-2 pl-6 text-[11px] text-slate-500 dark:text-slate-400">
              <input type="checkbox" checked={!!st.guestDeleteChecked} onChange={(e) => setSetupState((prev) => ({ ...prev, guestDeleteChecked: e.target.checked }))} className="mt-0.5" />
              <span>Delete investo-portfolio after success (explicit confirmation)</span>
            </label>
          </div>
        ) : st.guestStatus === 'ok' ? (
          <label className="flex items-start gap-2 text-xs bg-slate-50 dark:bg-slate-800 rounded-xl p-2.5">
            <input
              type="checkbox"
              checked={!!st.guestChecked}
              onChange={(e) => setSetupState((prev) => ({ ...prev, guestChecked: e.target.checked }))}
              className="mt-0.5"
            />
            <span className="flex-1">
              <span className="font-bold block">Guest portfolio in this browser (investo-portfolio)</span>
              <span className="text-slate-400">
                {(st.guest?.transactions || []).length} transactions — default unchecked; may belong to another account
                {(st.guestPreviewDropped || 0) > 0 ? ` · ${st.guestPreviewDropped} invalid row${st.guestPreviewDropped === 1 ? '' : 's'} will be dropped` : ''}
              </span>
            </span>
          </label>
        ) : null}
        {uncheckedDeleteKeys.length > 0 && (
          <label className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={!!st.deleteUnchecked}
              onChange={(e) => setSetupState((prev) => ({ ...prev, deleteUnchecked: e.target.checked }))}
              className="mt-0.5"
            />
            <span>Also delete unchecked local copies after success (explicit confirmation for: <span className="font-mono break-all">{uncheckedDeleteKeys.join(', ')}</span>)</span>
          </label>
        )}
      </div>
    );
  };

  const renderSetupWizard = (st) => {
    const previewDropped = (st.dropped?.length || 0)
      + (st.mirrors || []).filter((m) => m.checked && m.status === 'ok').reduce((n, m) => n + (m.previewDropped || 0), 0)
      + (st.guestChecked && st.guestStatus === 'ok' ? (st.guestPreviewDropped || 0) : 0);
    return (
    <div className="space-y-4">
      {st.loading && <div className="flex items-center gap-2 text-xs font-bold text-slate-400"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>}
      {!st.loading && (st.triage ? (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950 p-3 space-y-2">
          <p className="text-xs font-black text-rose-700 dark:text-rose-300">Vault setup needs attention</p>
          <p className="text-xs text-rose-700 dark:text-rose-300">{st.triage.message}</p>
          <p className="text-[11px] text-rose-700 dark:text-rose-300">Legacy plaintext data and local copies were left untouched.</p>
          <button onClick={handleSetupTriageRetry} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold">Sign out</button>
        </div>
      ) : (
        <>
          {st.cacheGate && st.cacheGate.status === 'ok' && !st.cacheGate.confirmed && (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950 p-3 space-y-2">
              <p className="text-xs font-black text-amber-700 dark:text-amber-300">Local encrypted backup on this device</p>
              <p className="text-[11px] text-amber-700 dark:text-amber-300">A valid encrypted local backup already exists on this device. Continuing will overwrite it. Download a copy first if you may need it.</p>
              <button onClick={() => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null })} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>
              <button onClick={handleSetupCacheOverwrite} className="w-full py-2.5 rounded-xl bg-amber-600 text-white text-xs font-bold">Overwrite local backup and continue</button>
            </div>
          )}
          {st.cacheGate && st.cacheGate.status === 'damaged' && (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950 p-3 space-y-2">
              <p className="text-xs font-black text-rose-700 dark:text-rose-300">Local encrypted backup is damaged</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300">The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation. Confirm deletion before continuing.</p>
              <button onClick={handleSetupDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">Delete damaged local backup</button>
            </div>
          )}
          {st.apiKeyCount > 0 && (
            <p className="text-amber-600 dark:text-amber-400 font-bold">{st.apiKeyCount === 1 ? '1 API key will stop working.' : `${st.apiKeyCount} API keys will stop working.`} API keys are unavailable for end-to-end encrypted accounts.</p>
          )}
          {st.kind === 'migration' && (
            <div className="space-y-2 text-xs text-slate-500 dark:text-slate-400">
              <p>Your existing plaintext data will be encrypted on this device and uploaded as a single encrypted vault.</p>
              {st.dropped?.length > 0 && (
                <div>
                  <p className="font-bold text-amber-600 dark:text-amber-400">{st.dropped.length} invalid legacy row{st.dropped.length === 1 ? '' : 's'} will be dropped:</p>
                  <ul className="max-h-28 overflow-auto list-disc pl-5">
                    {st.dropped.slice(0, 20).map((d, i) => (
                      <li key={i}>{d.kind || d.type || 'row'}: {d.reason || d.error || 'invalid'}</li>
                    ))}
                    {st.dropped.length > 20 && <li>…and {st.dropped.length - 20} more (download a backup for the full list)</li>}
                  </ul>
                </div>
              )}
              <p>Local mirrors (investo-portfolio-*): mirrors are snapshots of the active portfolio written only when exactly one portfolio was checked; they carry no per-transaction portfolioId and may be older than cloud data. Local-only transactions/assets default unchecked; price overrides default include; changed rows default keep the cloud value. {st.mirrors?.some((m) => m.status === 'ok') ? '' : 'No matching local mirrors found.'}</p>
              {previewDropped > 0 && (
                <p className="font-bold text-amber-600 dark:text-amber-400">{previewDropped} invalid row{previewDropped === 1 ? '' : 's'} will be dropped.</p>
              )}
            </div>
          )}
          {st.step === 'passphrase' && (
            <>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Your passphrase encrypts your portfolio. The server never sees it. Losing both your passphrase and recovery code makes the vault unrecoverable. Deleting your Google account and signing up again with the same email yields a new account, so the old vault and passphrase cannot be recovered.
              </p>
              <input
                type="password"
                autoComplete="new-password"
                aria-label="New passphrase"
                disabled={st.busy}
                value={st.passphrase || ''}
                onChange={(e) => setSetupState((prev) => ({ ...prev, passphrase: e.target.value, error: null }))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !st.busy && !(st.cacheGate && !st.cacheGate.confirmed)) handleSetupAction(); }}
                placeholder="Passphrase (12+ characters)"
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
              <input
                type="password"
                autoComplete="new-password"
                aria-label="Confirm new passphrase"
                disabled={st.busy}
                value={st.confirmPass ?? ''}
                onChange={(e) => setSetupState((prev) => ({ ...prev, confirmPass: e.target.value, error: null }))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !st.busy && !(st.cacheGate && !st.cacheGate.confirmed)) handleSetupAction(); }}
                placeholder="Confirm passphrase"
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
              <p className="text-[11px] text-slate-400">Use at least 12 characters (up to 1024). Leading and trailing spaces count — the passphrase is not trimmed. A long passphrase is harder to guess if the wrapped key is stolen.</p>
              {setupMirrorsList(st)}
              {previewDropped > 0 && (
                <p className="text-xs font-bold text-amber-600 dark:text-amber-400">{previewDropped} invalid row{previewDropped === 1 ? '' : 's'} will be dropped.</p>
              )}
              <p className="text-[11px] text-slate-400">{st.kind === 'setup' ? (st.guestChecked || (st.mirrors || []).some((m) => m.checked && m.status === 'ok') ? 'Selected local data will be imported.' : 'No local data selected — an empty Default portfolio will be created.') : 'Matching local mirrors are merged into legacy portfolios; other selected local data imports as extra portfolios.'}</p>
              <button
                disabled={st.busy || (st.cacheGate && !st.cacheGate.confirmed)}
                onClick={handleSetupAction}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold disabled:opacity-50"
              >
                {st.kind === 'migration' ? 'Continue migration' : 'Continue'}
              </button>
            </>
          )}
          {st.step === 'recovery' && (
            <>
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Save this recovery code. It is shown only once.</p>
              <code aria-label="Recovery code" className="block text-center text-base sm:text-lg leading-relaxed font-black tracking-widest bg-slate-100 dark:bg-slate-800 rounded-xl p-3 select-all break-all">
                {st.recovery.match(/.{1,4}/g)?.join(' ')}
              </code>
              <p className="text-[11px] text-slate-400">Re-enter the recovery code to confirm you saved it.</p>
              <input
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label="Re-enter recovery code"
                disabled={st.busy}
                value={st.recoveryInput || ''}
                onChange={(e) => setSetupState((prev) => ({ ...prev, recoveryInput: e.target.value, error: null }))}
                onKeyDown={(e) => { if (e.key === 'Enter' && !st.busy && !(st.cacheGate && !st.cacheGate.confirmed)) handleSetupAction(); }}
                placeholder="Re-enter recovery code"
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
              <button
                disabled={st.busy || (st.cacheGate && !st.cacheGate.confirmed)}
                onClick={handleSetupAction}
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {st.busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {st.kind === 'migration' ? 'Migrate to encrypted vault' : 'Create encrypted vault'}
              </button>
              <button
                disabled={st.busy}
                onClick={() => setSetupState((prev) => ({ ...prev, step: 'passphrase', recovery: null, recoveryInput: '', error: null }))}
                className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold"
              >
                Back
              </button>
            </>
          )}
          {st.error && <p role="alert" className="text-xs font-bold text-rose-500">{st.error}</p>}
          {overLimitState && (
            <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950 p-3 space-y-2">
              <p className="text-xs font-black text-rose-700 dark:text-rose-300">Vault too large</p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300">The vault exceeds the encryption/sync size limit. Your imported options are editable; download a backup, reduce the selected local data, or delete the legacy plaintext rows and start an empty vault.</p>
              <button
                onClick={() => {
                  if (st.kind === 'migration') {
                    const payload = {
                      legacySnapshot: st.snapshot,
                      mappedVault: st.vault,
                      droppedRows: st.dropped || [],
                      mirrors: (st.mirrors || []).map((m) => ({ key: m.key, status: m.status, data: m.data, raw: m.raw })),
                      guest: st.guestStatus === 'ok' ? st.guest : (st.guestStatus === 'unreadable' ? st.guestRaw : null),
                    };
                    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a'); a.href = url; a.download = 'investo-legacy-migration-preview.json';
                    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
                  } else {
                    const payload = { mirrors: (st.mirrors || []).map((m) => ({ key: m.key, status: m.status, data: m.data, raw: m.raw })), guest: st.guestStatus === 'unreadable' ? st.guestRaw : st.guest };
                    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a'); a.href = url; a.download = 'investo-local-import-preview.json';
                    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }
                }}
                className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
              >Download backup</button>
              <button
                onClick={() => { setOverLimitState(null); setSetupState((prev) => ({ ...prev, step: 'passphrase', error: null })); }}
                className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold"
              >Adjust import options</button>
              {st.kind === 'migration' && (
                <div className="space-y-2">
                  <label className="flex items-start gap-2 text-[11px] text-rose-700 dark:text-rose-300">
                    <input type="checkbox" checked={!!st.backupAck} onChange={(e) => setSetupState((prev) => ({ ...prev, backupAck: e.target.checked }))} className="mt-0.5" />
                    <span>I downloaded a backup of the legacy plaintext data shown above.</span>
                  </label>
                  <button
                    disabled={!st.backupAck}
                    onClick={handleDeleteLegacyStartEmpty}
                    className="w-full py-2 rounded-xl bg-rose-600 text-white text-xs font-bold disabled:opacity-40"
                  >Delete legacy plaintext rows and set up an empty vault</button>
                </div>
              )}
            </div>
          )}
          <button onClick={signOut} disabled={accountChoiceBusy} className="w-full py-2 text-xs font-bold text-slate-400 hover:text-slate-600 disabled:opacity-40">Sign out</button>
        </>
      ))}
    </div>
    );
  };

  const renderUnlockScreen = () => {
    const be = bootError;
    const hasCacheOk = cacheStatusRef.current === 'ok';
    const hasCacheDamaged = cacheStatusRef.current === 'damaged';
    const openDownload = () => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null });
    if (be?.type === 'unsupported') {
      return renderAuthFrame('Unsupported browser', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>Unsupported browser: this app needs Web Crypto, CompressionStream, and DecompressionStream to encrypt and decrypt your vault. Use a supported browser to migrate, or sign out to keep using guest mode. Legacy plaintext rows are left untouched.</p>
          <button onClick={signOut} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'unreachable') {
      return renderAuthFrame('Could not reach sync service', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>Could not reach sync service. Check your connection and try again.</p>
          <button onClick={handleRetryBoot} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          {hasCacheOk && <button onClick={openDownload} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'vault-unavailable' || be?.type === 'missing-keys') {
      return renderAuthFrame('Vault unavailable', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>{be?.message || 'Vault unavailable'}</p>
          <p>Vault key data is missing or unsupported. You can download a local copy if a valid cache exists, reset the vault, or sign out.</p>
          {hasCacheOk && (
            <button onClick={openDownload} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Download local copy</button>
          )}
          {hasCacheDamaged && (
            <>
              <p className="text-amber-600 dark:text-amber-400 font-bold">The local encrypted backup on this device is damaged.</p>
              <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>
            </>
          )}
          {bootState?.hasLegacyPortfolios && (
            <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Roll back encryption setup and migrate legacy data</button>
          )}
          <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'format-corrupted') {
      return renderAuthFrame('Vault format not supported / corrupted', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>Vault format not supported / corrupted: {be.message || 'the stored vault could not be validated.'}</p>
          {vaultRef.current && (
            <button onClick={() => exportVaultBackup(vaultRef.current)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Download backup</button>
          )}
          {hasCacheOk && (
            <button onClick={openDownload} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Download local copy</button>
          )}
          {hasCacheDamaged && (
            <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>
          )}
          {bootState?.hasLegacyPortfolios && (
            <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Roll back encryption setup and migrate legacy data</button>
          )}
          <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'reset-partial') {
      return renderAuthFrame('Vault reset incomplete', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>{be.message || 'Could not reset vault completely. Retry or sign out.'}</p>
          <button onClick={handleRetryBootAfterDelete} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          {hasCacheOk && <button onClick={openDownload} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'vault-missing') {
      return renderAuthFrame('Vault data is missing', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>Vault data is missing. No cloud copy exists on the server for this account, so the vault could not be unlocked or reset from recovery.</p>
          {be.damagedCache && <p className="text-amber-600 dark:text-amber-400 font-bold">The cached local snapshot on this device could not be decrypted with the current credentials. Download a copy with the cached credentials if possible before signing out.</p>}
          {hasCacheOk && (
            <button onClick={openDownload} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Download local copy</button>
          )}
          {hasCacheDamaged && (
            <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>
          )}
          <button onClick={signOut} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'cache-damaged') {
      return renderAuthFrame('Damaged local backup', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation.</p>
          <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>
          <button onClick={handleRetryBoot} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'unlock-failed') {
      return renderAuthFrame('Unlock failed', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p className="font-bold text-rose-500">{be.message || (be.credIsRecovery ? 'Wrong recovery code or damaged key data' : 'Wrong passphrase or damaged key data')}</p>
          <button onClick={handleRetryBoot} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          {hasCacheOk && <button onClick={openDownload} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
          {bootState?.hasLegacyPortfolios ? (
            <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Roll back encryption setup and migrate legacy data</button>
          ) : (
            <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
          )}
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    if (be?.type === 'error') {
      return renderAuthFrame('Sync error', (
        <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
          <p>{be.message || 'Could not reach sync service.'}</p>
          <button onClick={handleRetryBoot} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
          {hasCacheOk && <button onClick={openDownload} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
          <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
        </div>
      ));
    }
    return renderAuthFrame('Unlock your vault', (
      <div className="space-y-3">
        {offlineMode && <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400">Offline — unlocking from this device's encrypted cache.</p>}
        {cacheDamagedNotice && (
          <div className="text-[11px] bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl p-2.5 space-y-1.5 text-amber-700 dark:text-amber-400">
            <p className="font-bold">The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation.</p>
            <button onClick={handleDeleteDamagedCache} className="w-full py-1.5 rounded-lg bg-rose-600 text-white font-bold text-xs">Delete damaged local backup</button>
          </div>
        )}
        {uiNotice && (
          <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400">{uiNotice}</p>
        )}
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={unlockMode === 'passphrase'}
            onClick={() => { setUnlockMode('passphrase'); setUnlockError(null); }}
            className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${unlockMode === 'passphrase' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}
          >Passphrase</button>
          <button
            type="button"
            aria-pressed={unlockMode === 'recovery'}
            onClick={() => { setUnlockMode('recovery'); setUnlockError(null); }}
            className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${unlockMode === 'recovery' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}
          >Recovery code</button>
        </div>
        {unlockMode === 'passphrase' ? (
          <input
            type="password"
            autoComplete="current-password"
            aria-label="Passphrase"
            autoFocus
            value={unlockPassphrase}
            onChange={(e) => { setUnlockPassphrase(e.target.value); setUnlockError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && unlockPassphrase && !unlockBusy) handleUnlockSubmit(); }}
            placeholder="Passphrase"
            className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500"
          />
        ) : (
          <>
            <input
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label="Recovery code"
              autoFocus
              value={unlockRecovery}
              onChange={(e) => { setUnlockRecovery(e.target.value); setUnlockError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && unlockRecovery && !unlockBusy) handleUnlockSubmit(); }}
              placeholder="Recovery code"
              className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-[11px] text-slate-400">Recovery unlock is online-only. After unlocking you must set a new passphrase and regenerate the recovery code.</p>
          </>
        )}
        {unlockError && <p role="alert" className="text-xs font-bold text-rose-500">{unlockError}</p>}
        <button
          disabled={unlockBusy || (unlockMode === 'passphrase' ? !unlockPassphrase : !unlockRecovery)}
          onClick={handleUnlockSubmit}
          className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {unlockBusy && <Loader2 className="w-4 h-4 animate-spin" />}
          Unlock
        </button>
        <div className="flex flex-wrap gap-2 justify-center pt-1">
          {hasCacheOk && (
            <button
              onClick={openDownload}
              className="text-[11px] font-bold text-slate-500 hover:text-slate-700 underline"
            >Download local copy</button>
          )}
          {hasCacheDamaged && (
            <button onClick={handleDeleteDamagedCache} className="text-[11px] font-bold text-rose-500 hover:text-rose-700 underline">Delete damaged local backup</button>
          )}
          <button onClick={signOut} className="text-[11px] font-bold text-slate-500 hover:text-slate-700 underline">Sign out</button>
        </div>
      </div>
    ));
  };

  const renderKeyChangeScreen = () => renderAuthFrame('Set a new passphrase', (
    <div className="space-y-3">
      <p className="text-xs text-slate-500 dark:text-slate-400">Your recovery code was used to unlock this vault. Set a new passphrase and regenerate the recovery code to continue. The new passphrase needs at least 12 characters (up to 1024); leading and trailing spaces count — it is not trimmed.</p>
      {forceStep === 'passphrase' ? (
        <>
          <input type="password" autoComplete="new-password" aria-label="New passphrase" autoFocus disabled={forceBusy} value={forcePass} onChange={(e) => { setForcePass(e.target.value); setForceError(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && !forceBusy) handleForceResetContinue(); }} placeholder="New passphrase (12+ characters)" className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50" />
          <input type="password" autoComplete="new-password" aria-label="Confirm new passphrase" disabled={forceBusy} value={forceConfirm} onChange={(e) => { setForceConfirm(e.target.value); setForceError(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && !forceBusy) handleForceResetContinue(); }} placeholder="Confirm new passphrase" className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50" />
          <button disabled={forceBusy} onClick={handleForceResetContinue} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold disabled:opacity-50">Continue</button>
        </>
      ) : (
        <>
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Save your new recovery code. It is shown only once.</p>
          <code aria-label="New recovery code" className="block text-center text-base sm:text-lg leading-relaxed font-black tracking-widest bg-slate-100 dark:bg-slate-800 rounded-xl p-3 select-all break-all">
            {forceRecoveryNew?.match(/.{1,4}/g)?.join(' ')}
          </code>
          <input autoComplete="off" autoCapitalize="none" spellCheck={false} aria-label="Re-enter new recovery code" autoFocus disabled={forceBusy} value={forceRecoveryInput} onChange={(e) => { setForceRecoveryInput(e.target.value); setForceError(null); }} onKeyDown={(e) => { if (e.key === 'Enter' && !forceBusy) handleForceResetSubmit(); }} placeholder="Re-enter new recovery code" className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50" />
          <button disabled={forceBusy} onClick={handleForceResetSubmit} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2">
            {forceBusy && <Loader2 className="w-4 h-4 animate-spin" />} {forceKeysWrittenRef.current ? 'Retry' : 'Save new passphrase and recovery code'}
          </button>
        </>
      )}
      {forceError && <p role="alert" className="text-xs font-bold text-rose-500">{forceError}</p>}
      <button onClick={signOut} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Sign out</button>
    </div>
  ));


  const renderAccountModeScreen = () => {
    const legacy = !!bootState?.hasLegacyPortfolios;
    return renderAuthFrame(legacy ? 'Choose account type' : 'Choose how to save your portfolio', (
      <div className="space-y-3">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {legacy
            ? 'This account has portfolio data stored without end-to-end encryption. Choose how to keep using it.'
            : 'Pick how this account stores your portfolio on the server.'}
        </p>
        <div className="space-y-2">
          <button
            type="button"
            onClick={handleChooseRegular}
            disabled={accountChoiceBusy}
            className="w-full text-left p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50 space-y-1"
          >
            <span className="block text-sm font-black">{legacy ? 'Keep regular account' : 'Use regular account'}</span>
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">Portfolio data syncs to the server without end-to-end encryption. API keys are available.</span>
          </button>
          <button
            type="button"
            onClick={handleChooseSecret}
            disabled={accountChoiceBusy}
            className="w-full text-left p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:opacity-50 space-y-1"
          >
            <span className="block text-sm font-black">{legacy ? 'Migrate to secret account' : 'Set up secret account'}</span>
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">End-to-end encrypted vault: only ciphertext is stored on the server. API keys are not available.</span>
          </button>
        </div>
        {legacy && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Choosing regular keeps your existing portfolio and API keys. Choosing secret migrates your portfolio into an encrypted vault and deletes existing API keys.
          </p>
        )}
        {accountChoiceBusy && (
          <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading account…
          </p>
        )}
        {accountChoiceError && <p role="alert" className="text-xs font-bold text-rose-500">{accountChoiceError}</p>}
        <button onClick={signOut} className="w-full py-2 text-xs font-bold text-slate-400 hover:text-slate-600">Sign out</button>
      </div>
    ));
  };

  if (authPhase === 'checking') {
    // Neutral splash: no portfolio UI, no profile-, title-, or account-derived content.
    return (
      <div className={`min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center${dark ? ' dark' : ''}`} role="status" aria-label="Checking your session">
        <Loader2 className="w-6 h-6 animate-spin text-slate-400" aria-hidden="true" />
        <span className="sr-only">Checking your session…</span>
      </div>
    );
  }
  if (authPhase === 'account-mode') {
    return renderAccountModeScreen();
  }
  if (authPhase === 'setup' || authPhase === 'migration') {
    return renderAuthFrame(authPhase === 'setup' ? 'Set up end-to-end encryption' : 'Migrate to end-to-end encryption', (
      renderSetupWizard(setupState || { kind: authPhase, loading: true })
    ));
  }
  if (authPhase === 'incomplete-setup' || authPhase === 'vault-without-keys') {
    const legacyExists = !!bootState?.hasLegacyPortfolios;
    const cacheOk = cacheStatusRef.current === 'ok';
    const cacheDamaged = cacheStatusRef.current === 'damaged';
    const cachePending = !!cacheRef.current?.pending;
    const openDownload = () => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null });
    const openIncompleteRestorePrompt = () => {
      const uid = userIdRef.current || userRef.current?.id;
      const cacheRes = uid ? readVaultCache(uid) : { status: 'absent' };
      if (cacheRes.status !== 'ok') {
        setCacheStatusAndRef(cacheRes.status, null);
        if (cacheRes.status === 'damaged') setCacheDamagedNotice(true);
        else setUiNotice('No local encrypted backup is available.');
        setIncompleteRestore(null);
        return;
      }
      if (!validateVaultKeysRow(cacheRes.cache.keys, uid).ok) {
        setCacheStatusAndRef('damaged', null);
        setCacheDamagedNotice(true);
        setIncompleteRestore(null);
        return;
      }
      setIncompleteRestore({
        mode: cacheRes.cache.pending ? 'pending' : 'clean',
        credType: 'passphrase',
        cred: '',
        error: null,
        busy: false,
      });
    };
    return renderAuthFrame(authPhase === 'incomplete-setup' ? 'Incomplete vault setup' : 'Vault data without keys', (
      <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
        <p>{authPhase === 'incomplete-setup'
          ? 'Your vault keys exist but the encrypted vault data is missing. Restore it from the local encrypted copy on this device, delete the incomplete vault key and migrate or set up a new vault, or sign out.'
          : 'Encrypted vault data exists but its keys are missing. You can delete the orphan encrypted vault and migrate legacy data if present, or set up a new vault, or sign out.'}</p>
        {uiNotice && <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400">{uiNotice}</p>}
        {cacheDamaged && (
          <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl p-2.5 space-y-1.5 text-amber-700 dark:text-amber-400">
            <p className="font-bold">The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation.</p>
            {incompleteRestore?.damagedCopy && incompleteRestore.error && <p role="alert" className="text-[11px] font-bold text-rose-600 dark:text-rose-400">{incompleteRestore.error}</p>}
            {incompleteRestore?.damagedCopy && (
              <button onClick={openDownload} className="w-full py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs">Download local copy</button>
            )}
            <button onClick={handleDeleteDamagedCache} className="w-full py-1.5 rounded-lg bg-rose-600 text-white font-bold text-xs">Delete damaged local backup</button>
          </div>
        )}
        {authPhase === 'incomplete-setup' && cacheOk && !incompleteRestore && (
          <button onClick={openIncompleteRestorePrompt} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">{cachePending ? 'Restore local pending vault' : 'Restore local copy'}</button>
        )}
        {authPhase === 'incomplete-setup' && cacheOk && incompleteRestore && incompleteRestore.overLimit && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950 p-3 space-y-2">
            <p className="text-xs font-black text-rose-700 dark:text-rose-300">Vault too large</p>
            <p className="text-[11px] text-rose-700 dark:text-rose-300">
              {incompleteRestore.overLimit.stage === 'plaintext'
                ? 'This vault is too large to encrypt (over 5,000,000 bytes of plaintext). Your cached copy has not been changed. Download a backup and reduce the vault size to save.'
                : 'The encrypted vault is too large to save to the cloud (over 400,000 characters). Your cached copy has not been changed. Reduce the vault size to save.'}
            </p>
            <button onClick={() => exportVaultBackup(incompleteRestore.overLimit.vault)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>
            <button onClick={handleOpenIncompleteOverLimit} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Open local vault to reduce size</button>
            <button onClick={() => setIncompleteRestore(null)} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold">Cancel</button>
          </div>
        )}
        {authPhase === 'incomplete-setup' && cacheOk && incompleteRestore && !incompleteRestore.overLimit && (
          <div className="rounded-2xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950 p-3 space-y-2">
            <p className="text-xs font-black">{incompleteRestore.mode === 'pending' ? 'Restore local pending vault' : 'Restore local copy'}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Enter the passphrase or recovery code for this cached copy. A fresh encrypted snapshot will be created and uploaded.</p>
            <div className="flex gap-2">
              <button
                type="button"
                aria-pressed={(incompleteRestore.credType || 'passphrase') === 'passphrase'}
                onClick={() => setIncompleteRestore((m) => m ? { ...m, credType: 'passphrase', cred: '', error: null, wrapMismatch: false, damagedCopy: false } : m)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${(incompleteRestore.credType || 'passphrase') === 'passphrase' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}
              >Passphrase</button>
              <button
                type="button"
                aria-pressed={incompleteRestore.credType === 'recovery'}
                onClick={() => setIncompleteRestore((m) => m ? { ...m, credType: 'recovery', cred: '', error: null, wrapMismatch: false, damagedCopy: false } : m)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${incompleteRestore.credType === 'recovery' ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-500'}`}
              >Recovery code</button>
            </div>
            {(incompleteRestore.credType || 'passphrase') === 'passphrase' ? (
              <input
                type="password"
                autoComplete="current-password"
                aria-label="Passphrase for cached vault"
                autoFocus
                disabled={incompleteRestore.busy}
                value={incompleteRestore.cred || ''}
                onChange={(e) => setIncompleteRestore((m) => m ? { ...m, cred: e.target.value, error: null, wrapMismatch: false, damagedCopy: false } : m)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (incompleteRestore.cred || '').trim() && !incompleteRestore.busy) handleIncompleteRestoreSubmit(); }}
                placeholder="Passphrase"
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
            ) : (
              <input
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-label="Recovery code for cached vault"
                autoFocus
                disabled={incompleteRestore.busy}
                value={incompleteRestore.cred || ''}
                onChange={(e) => setIncompleteRestore((m) => m ? { ...m, cred: e.target.value, error: null, wrapMismatch: false, damagedCopy: false } : m)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (incompleteRestore.cred || '').trim() && !incompleteRestore.busy) handleIncompleteRestoreSubmit(); }}
                placeholder="Recovery code"
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-xl px-3 py-2.5 text-sm font-mono outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              />
            )}
            {incompleteRestore.error && <p role="alert" className="text-xs font-bold text-rose-500">{incompleteRestore.error}</p>}
            {incompleteRestore.wrapMismatch && cacheOk && (
              <button onClick={openDownload} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>
            )}
            <button
              disabled={incompleteRestore.busy || !(incompleteRestore.cred || '').trim()}
              onClick={handleIncompleteRestoreSubmit}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {incompleteRestore.busy && <Loader2 className="w-4 h-4 animate-spin" />}
              Restore
            </button>
            <button onClick={() => setIncompleteRestore(null)} disabled={incompleteRestore.busy} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 text-xs font-bold disabled:opacity-40">Cancel</button>
          </div>
        )}
        {cacheOk && (
          <button onClick={openDownload} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold">Download local copy</button>
        )}
        {!cacheOk && cacheDamaged && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">Delete the damaged local backup to continue and overwrite it.</p>
        )}
        <button
          disabled={cacheDamaged}
          onClick={async () => {
            if (!legacyExists) { await handleDeleteOrphanVault(); return; }
            if (!window.confirm(authPhase === 'incomplete-setup'
              ? 'Migrate legacy data? This deletes the incomplete vault key row and opens migration.'
              : 'Migrate legacy data? This deletes the orphan encrypted vault row and opens migration.')) return;
            await handleResetVault();
          }}
          className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold disabled:opacity-40"
        >
          {legacyExists
            ? (authPhase === 'incomplete-setup' ? 'Migrate legacy data (removes incomplete vault key)' : 'Migrate legacy data (deletes orphan encrypted vault)')
            : (authPhase === 'incomplete-setup' ? 'Set up a new vault' : 'Delete orphan vault data and set up new vault')}
        </button>
        <button onClick={signOut} className="w-full py-2 text-xs font-bold text-slate-400 hover:text-slate-600">Sign out</button>
      </div>
    ));
  }
  if (authPhase === 'unlock' || authPhase === 'unlocking') {
    if (forceResetPending) return renderKeyChangeScreen();
    return renderUnlockScreen();
  }
  if (authPhase === 'guest' && guestDamaged) {
    return renderAuthFrame('Guest data on this browser is unreadable', (
      <div className="space-y-3 text-xs text-slate-500 dark:text-slate-400">
        <p>The unencrypted guest portfolio stored in this browser could not be read. Your raw local data has been left untouched and nothing will be overwritten until you explicitly discard it.</p>
        <p className="font-bold text-amber-600 dark:text-amber-400">Download a copy of the raw data before discarding it.</p>
        <button
          onClick={() => {
            let raw = guestRawRef.current;
            if (raw === null || raw === undefined) { try { raw = localStorage.getItem(LS_KEY); } catch { raw = null; } }
            raw = raw ?? '';
            const blob = new Blob([raw], { type: 'text/plain;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = 'investo-guest-raw.txt';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
          className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold"
        >Download local copy</button>
        <button onClick={handleGuestDiscardDamaged} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Discard local data and start empty</button>
      </div>
    ));
  }
  return (
    <div className={`min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans p-4 md:p-8${dark ? ' dark' : ''}`}>
      <div className="max-w-7xl mx-auto space-y-4">

        {blockingOverlay?.type === 'terminal' && (
          <div role="alert" aria-label="Sync paused" className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950 p-3 sm:p-4 space-y-2 text-rose-800 dark:text-rose-200 shadow">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-black">Sync paused</p>
                <p className="text-[11px] break-words">{blockingOverlay.error || 'Automatic sync stopped. Retry manually or sign out.'}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={handleTerminalRetry} className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Retry</button>
              <button onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }} className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>
              <button onClick={signOut} disabled={isSigningOut} className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300 text-xs font-bold disabled:opacity-40">Sign out</button>
            </div>
          </div>
        )}

        {/* Menu */}
        <div className="sticky top-0 z-30 bg-slate-50/95 dark:bg-slate-950/95 backdrop-blur-sm -mx-4 md:-mx-8 px-4 md:px-8 py-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setModalPortfolioId(portfolioId); setAddTxOpen(true); }}
            className={`h-10 w-10 sm:w-auto sm:px-4 rounded-xl font-bold transition-all flex items-center justify-center sm:justify-start gap-2 shadow-lg active:scale-95 bg-blue-600 hover:bg-blue-700 text-white${transactions.length === 0 ? ' animate-[pulse-ring_2s_ease-in-out_infinite]' : ''}`}
          >
            <Plus className="w-4 h-4 sm:hidden" />
            <span className="hidden sm:inline text-sm">New Transaction</span>
          </button>
          {/* Portfolio Switcher — only for signed-in users with multiple portfolios */}
          {user && portfolios.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setPortfolioSwitcherOpen((v) => !v)}
                className="h-10 flex items-center gap-1.5 px-3 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 transition-all text-xs font-bold"
                title="Switch portfolio"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span className="hidden sm:inline max-w-[120px] truncate">{checkedPortfolioIds.size > 1 ? `${checkedPortfolioIds.size} portfolios` : portfolios.find((p) => p.id === portfolioId)?.name || 'Portfolio'}</span>
                <ChevronDown className={`w-3 h-3 transition-transform ${portfolioSwitcherOpen ? 'rotate-180' : ''}`} />
              </button>
              {portfolioSwitcherOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => { setPortfolioSwitcherOpen(false); setRenamingPortfolioId(null); }} />
                  <div className="absolute left-0 top-full mt-2 w-64 bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-3 z-50 space-y-1">
                    {portfolios.map((p) => (
                      <div key={p.id} className="group flex items-center gap-1">
                        {renamingPortfolioId === p.id ? (
                          <form
                            className="flex-1 flex gap-1"
                            onSubmit={(e) => { e.preventDefault(); handleRenamePortfolio(p.id, renamingPortfolioName); }}
                          >
                            <input
                              autoFocus
                              value={renamingPortfolioName}
                              onChange={(e) => setRenamingPortfolioName(e.target.value)}
                              className="flex-1 bg-slate-100 dark:bg-slate-700 rounded-lg px-2 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none focus:ring-2 focus:ring-blue-500"
                              onKeyDown={(e) => { if (e.key === 'Escape') { setRenamingPortfolioId(null); } }}
                            />
                            <button type="submit" className="p-1.5 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors">
                              <Check className="w-3 h-3" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              onClick={(e) => { e.stopPropagation(); togglePortfolioCheck(p.id); }}
                              className={`w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 transition-all ${
                                checkedPortfolioIds.has(p.id)
                                  ? 'bg-blue-500 border-blue-500 text-white'
                                  : 'border-slate-300 dark:border-slate-600'
                              }`}
                              title={checkedPortfolioIds.has(p.id) ? 'Hide from view' : 'Show in view'}
                            >
                              {checkedPortfolioIds.has(p.id) && <Check className="w-2.5 h-2.5" />}
                            </button>
                            <button
                              onClick={() => switchPortfolio(p.id)}
                              className="flex-1 flex items-center gap-2 px-2 py-2 rounded-xl text-xs font-bold transition-all text-left text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                              title="Set as active portfolio"
                            >
                              <span className="truncate">{p.name}</span>
                            </button>
                            <button
                              onClick={() => { setRenamingPortfolioId(p.id); setRenamingPortfolioName(p.name); }}
                              className="p-1.5 rounded-lg text-slate-300 dark:text-slate-600 hover:text-slate-500 dark:hover:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 opacity-0 group-hover:opacity-100 transition-all"
                              title="Rename"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            {portfolios.length > 1 && (
                              <button
                                onClick={() => handleDeletePortfolio(p.id)}
                                className="p-1.5 rounded-lg text-slate-300 dark:text-slate-600 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 opacity-0 group-hover:opacity-100 transition-all"
                                title="Delete portfolio"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    ))}
                    <div className="border-t border-slate-100 dark:border-slate-700 pt-1 mt-1">
                      <form
                        className="flex gap-1"
                        onSubmit={(e) => { e.preventDefault(); handleCreatePortfolio(newPortfolioName); }}
                      >
                        <input
                          value={newPortfolioName}
                          onChange={(e) => setNewPortfolioName(e.target.value)}
                          placeholder="New portfolio name…"
                          className="flex-1 bg-slate-100 dark:bg-slate-700 rounded-lg px-2 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                          type="submit"
                          disabled={!newPortfolioName.trim()}
                          className="p-1.5 rounded-lg bg-blue-500 text-white hover:bg-blue-600 transition-colors disabled:opacity-30"
                          title="Create portfolio"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">
          {supabase && (
            user ? (
              <button
                onClick={signOut}
                disabled={isSigningOut}
                className="h-10 flex items-center gap-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all disabled:opacity-50 group"
                title="Sign out"
              >
                {user.avatar ? (
                  <img src={user.avatar} alt="" className="w-5 h-5 rounded-full" referrerPolicy="no-referrer" />
                ) : (
                  <Cloud className="w-4 h-4 text-slate-500" />
                )}
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 hidden sm:inline max-w-[100px] truncate">{user.name || user.email}</span>
                {isSigningOut ? <RefreshCw className="w-4 h-4 text-slate-400 animate-spin" /> : <LogOut className="w-4 h-4 text-slate-400 group-hover:text-rose-500 transition-colors" />}
              </button>
            ) : (
              <button
                onClick={signInWithGoogle}
                className="h-10 flex items-center gap-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all"
                title="Sign in"
              >
                <LogIn className="w-4 h-4 text-slate-500" />
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300 hidden sm:inline">Sign in</span>
              </button>
            )
          )}
          <div className="relative flex">
            <button
              onClick={() => setAboutOpen((v) => !v)}
              className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-500 transition-all flex items-center justify-center"
              title="Menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            {aboutOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setAboutOpen(false)} />
                <div className="absolute right-0 top-full mt-2 w-72 bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 p-5 z-50 space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="bg-blue-600 p-2.5 rounded-xl shadow-lg shadow-blue-200 dark:shadow-blue-900">
                      <BarChart3 className="text-white w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-lg font-black tracking-tight text-slate-800 dark:text-slate-100 uppercase">What I Have</h3>
                      <span className="bg-emerald-50 dark:bg-emerald-950 text-emerald-700 text-[9px] font-black px-1.5 py-1 rounded-full inline-flex items-center gap-1 uppercase tracking-wider leading-none">
                        <Zap className="w-2.5 h-2.5 fill-current flex-shrink-0" /> Real Market Data
                      </span>
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
Record your wealth. Stocks use real market data from Yahoo Finance.
                  </p>
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                    <div className="flex items-center gap-3 px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-700">
                      <Landmark className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <div className="flex-1">
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">Currency</p>
                        <p className="text-[10px] text-slate-400 text-left">Display values in</p>
                      </div>
                      <div className="flex bg-slate-200 dark:bg-slate-600 rounded-lg p-0.5">
                        <button
                          onClick={() => toggleCurrency('USD')}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold transition-all ${displayCurrency === 'USD' ? 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 shadow-sm' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'}`}
                        >
                          $ USD
                        </button>
                        <button
                          onClick={() => toggleCurrency('EUR')}
                          className={`px-2.5 py-1 rounded-md text-xs font-bold transition-all ${displayCurrency === 'EUR' ? 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 shadow-sm' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-300'}`}
                        >
                          € EUR
                        </button>
                      </div>
                    </div>
                    <button
                      onClick={() => { toggleDark(); setAboutOpen(false); }}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors"
                    >
                      {dark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-600 dark:text-slate-300" />}
                      <div>
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">{dark ? 'Light mode' : 'Dark mode'}</p>
                        <p className="text-[10px] text-slate-400 text-left">Switch appearance</p>
                      </div>
                    </button>
                  </div>
                  {user && authPhase === 'unlocked' && (
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                    <button
                      onClick={openSecurityModal}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors"
                    >
                      <ShieldCheck className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <div>
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">Security</p>
                        <p className="text-[10px] text-slate-400 text-left">Passphrase, recovery key & backup</p>
                      </div>
                    </button>
                  </div>
                  )}
                  <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                    <button
                      onClick={() => { setAboutOpen(false); generateAIInsights(); }}
                      disabled={stats.length === 0}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors disabled:opacity-40"
                    >
                      <Sparkles className="w-4 h-4 text-violet-500" />
                      <div>
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">AI Insights</p>
                        <p className="text-[10px] text-slate-400 text-left">Analyze your portfolio with AI</p>
                      </div>
                    </button>
                    <button
                      onClick={() => { setImportText(''); setModalMode('import'); setAboutOpen(false); }}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors"
                    >
                      <Upload className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <div>
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">Import</p>
                        <p className="text-[10px] text-slate-400 text-left">CSV or Google Sheets</p>
                      </div>
                    </button>
                    <button
                      onClick={() => { exportCSV(); setAboutOpen(false); }}
                      disabled={transactions.length === 0}
                      className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors disabled:opacity-40"
                    >
                      <Download className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <div>
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200 text-left">Export</p>
                        <p className="text-[10px] text-slate-400 text-left">Download as CSV</p>
                      </div>
                    </button>
                  </div>
                  <div className="flex gap-2 pt-2 border-t border-slate-100 dark:border-slate-700">
                    <a
                      href="https://github.com/sdaveas/investo-js"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 flex flex-col items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors"
                    >
                      <Github className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">GitHub</p>
                    </a>
                    <a
                      href="https://buymeacoffee.com/br3gan"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 flex flex-col items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-colors"
                    >
                      <Coffee className="w-4 h-4 text-amber-500" />
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Buy me a coffee</p>
                    </a>
                  </div>
                </div>
              </>
            )}
          </div>
          </div>
        </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">

          {/* ── Sidebar ──────────────────────────────────────────────────── */}
          {sidebarOpen && transactions.length > 0 && (
          <aside className="lg:col-span-4 space-y-4">

            {/* Overview */}
            {(selectedTickers.length > 0 || hasCashTx) && (
            <div ref={overviewRef} className="bg-white dark:bg-slate-800 p-4 sm:p-6 rounded-2xl sm:rounded-[2.5rem] shadow-sm border border-slate-200 dark:border-slate-700 space-y-4">
              <button onClick={() => setOverviewOpen(v => !v)} className="w-full flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <BarChart3 className="w-4 h-4" /> Overview
                </h3>
                <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${overviewOpen ? 'rotate-90' : ''}`} />
              </button>

              {overviewOpen && (() => {
                const lastPoint = convertedChartData[convertedChartData.length - 1];
                const visTxs = transactions.filter(tx => !hiddenAssets.has(tx.ticker));
                // Stock calculations
                const visibleStockTickers = selectedTickers.filter(t => !hiddenAssets.has(t));
                const stockBuys = visTxs.reduce((s, tx) => s + (tx.type === 'buy' ? convertTxAmount(tx) : 0), 0);
                const stockSells = visTxs.reduce((s, tx) => s + (tx.type === 'sell' ? convertTxAmount(tx) : 0), 0);
                const stockValue = visibleStockTickers.reduce((s, t) => s + (lastPoint?.[t] ?? 0), 0);
                const stockReturn = stockValue + stockSells - stockBuys;
                const stockReturnPct = stockBuys > 0 ? (stockReturn / stockBuys) * 100 : 0;
                const stockPositive = stockReturn >= 0;
                // Bank calculations
                const bankDeposited = visTxs.reduce((s, tx) => s + (tx.type === 'deposit' ? convertTxAmount(tx) : 0), 0);
                const bankWithdrawn = visTxs.reduce((s, tx) => s + (tx.type === 'withdraw' ? convertTxAmount(tx) : 0), 0);
                const bankBalance = bankDeposited - bankWithdrawn;
                // Net worth
                const netWorth = stockValue + bankBalance;
                return (
                <div className="space-y-3">
                  {/* Stocks */}
                  {stockBuys > 0 && (
                  <div className="p-4 rounded-2xl border bg-emerald-500/10 border-emerald-500/20 space-y-3">
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Stocks Invested</p>
                        <p className="text-xl font-black">{formatCurrency(stockBuys)}</p>
                      </div>
                      <p className="text-[10px] font-bold text-slate-400">{visibleStockTickers.length} asset{visibleStockTickers.length !== 1 ? 's' : ''}</p>
                    </div>
                    {stockSells > 0 && (
                    <>
                      <div className="border-t border-slate-200 dark:border-slate-700" />
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Stocks Sold</p>
                        <p className="text-xl font-black text-emerald-600 dark:text-emerald-400">{formatCurrency(stockSells)}</p>
                      </div>
                    </>
                    )}
                    <div className="border-t border-slate-200 dark:border-slate-700" />
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Return</p>
                        <p className={`text-xl font-black ${stockPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{formatCurrency(stockReturn)}</p>
                      </div>
                      <span className={`text-xs font-black px-2 py-1 rounded-lg ${stockPositive ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/20 text-rose-600 dark:text-rose-400'}`}>{stockPositive ? '+' : ''}{stockReturnPct.toFixed(1)}%</span>
                    </div>
                  </div>
                  )}
                  {/* Bank */}
                  {hasCashTx && !hiddenAssets.has(CASH_TICKER) && (
                  <div className="p-4 rounded-2xl border bg-indigo-500/10 border-indigo-500/20 space-y-3">
                    <div>
                      <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Bank Deposits</p>
                      <p className="text-xl font-black text-indigo-600 dark:text-indigo-400">{formatCurrency(bankDeposited)}</p>
                    </div>
                    {bankWithdrawn > 0 && (
                    <>
                      <div className="border-t border-slate-200 dark:border-slate-700" />
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Withdrawals</p>
                        <p className="text-xl font-black text-amber-600 dark:text-amber-400">{formatCurrency(bankWithdrawn)}</p>
                      </div>
                      <div className="border-t border-slate-200 dark:border-slate-700" />
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Bank Balance</p>
                        <p className="text-xl font-black text-indigo-600 dark:text-indigo-400">{formatCurrency(bankBalance)}</p>
                      </div>
                    </>
                    )}
                  </div>
                  )}
                  {/* Net Worth */}
                  <div className="p-4 rounded-2xl border bg-slate-50 dark:bg-slate-700/50 border-slate-200 dark:border-slate-700">
                    <div className="flex justify-between items-center">
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest">Net Worth</p>
                        <p className="text-2xl font-black">{formatCurrency(netWorth)}</p>
                      </div>
                      <p className="text-[10px] font-bold text-slate-400">{transactions.length} tx</p>
                    </div>
                  </div>
                </div>
                );
              })()}
            </div>
            )}

            {/* History */}
            {(selectedTickers.length > 0 || hasCashTx) && (
            <div ref={historyRef} className="bg-white dark:bg-slate-800 p-4 sm:p-6 rounded-2xl sm:rounded-[2.5rem] shadow-sm border border-slate-200 dark:border-slate-700 flex flex-col" style={historyOpen ? { maxHeight: statsOpenHeightRef.current > 0 ? statsOpenHeightRef.current : '50vh', overflow: 'hidden' } : undefined}>
              <button onClick={() => setHistoryOpen(v => !v)} className={`w-full flex items-center justify-between ${historyOpen ? 'mb-4' : ''}`}>
                <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <History className="w-4 h-4" /> History
                </h3>
                <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${historyOpen ? 'rotate-90' : ''}`} />
              </button>
              {historyOpen && <div className="space-y-4 flex-1 min-h-0 overflow-y-auto pr-1 custom-scrollbar">
                {selectedTickers.map((ticker) => {
                  const asset = selectedAssets[ticker];
                  const txs = [...(txByTicker[ticker] || [])].reverse(); // newest first in sidebar
                  if (!asset || txs.length === 0) return null;
                  return (
                    <div key={ticker} className={`space-y-1.5 transition-opacity ${hiddenAssets.has(ticker) ? 'opacity-50' : ''}`}>
                      <div className="flex items-center gap-2 mb-1">
                        <div className="relative">
                          <button
                            onClick={() => setColorPickerTicker((prev) => prev === ticker ? null : ticker)}
                            className="w-1.5 h-4 rounded-full cursor-pointer hover:scale-150 transition-transform"
                            style={{ backgroundColor: asset.color }}
                            title="Change color"
                          />
                          {colorPickerTicker === ticker && (
                            <div className="absolute left-4 top-0 z-50 flex gap-1.5 p-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl">
                              {COLORS.map((c) => (
                                <button
                                  key={c}
                                  onClick={() => {
                                    setSelectedAssets((prev) => ({ ...prev, [ticker]: { ...prev[ticker], color: c } }));
                                    setColorPickerTicker(null);
                                  }}
                                  className={`w-5 h-5 rounded-full transition-transform hover:scale-125 ${asset.color === c ? 'ring-2 ring-slate-900 dark:ring-white ring-offset-1 ring-offset-white dark:ring-offset-slate-800' : ''}`}
                                  style={{ backgroundColor: c }}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                        <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex-1 truncate">{asset.name} ({ticker})</p>
                        <button onClick={() => openBuyForTicker(ticker)} className="p-1 rounded-lg bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 transition-colors" title="Record buy">
                          <Plus className="w-3 h-3" />
                        </button>
                        {ownedTickers.includes(ticker) && (
                          <button onClick={() => openSellModal(ticker)} className="p-1 rounded-lg bg-rose-500/20 text-rose-400 hover:bg-rose-500/30 transition-colors" title="Record sell">
                            <Minus className="w-3 h-3" />
                          </button>
                        )}
                        <button onClick={() => toggleHideAsset(ticker)} className={`p-1 rounded-lg transition-colors ${hiddenAssets.has(ticker) ? 'bg-amber-500/20 text-amber-400 hover:bg-amber-500/30' : 'bg-slate-600/20 text-slate-500 hover:bg-slate-600/30'}`} title={hiddenAssets.has(ticker) ? 'Show in net worth' : 'Hide from net worth'}>
                          {hiddenAssets.has(ticker) ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                        </button>
                      </div>
                      {txs.map((tx) => (
                        <div key={tx.id} onClick={() => openEditModal(tx)} className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer transition-all hover:brightness-125 ${tx.type === 'buy' ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 border-rose-500/20 text-rose-600 dark:text-rose-400'}`}>
                          <span className="uppercase text-[10px] font-black w-8">{tx.type}</span>
                          <span className="flex-1 text-slate-700 dark:text-slate-300">{formatCurrency(convertTxAmount(tx))}{tx.shares != null ? <span className="text-slate-400 ml-1">{Math.round(tx.shares * 10000) / 10000} sh</span> : ''}{tx.priceAtEntry ? <span className="text-slate-400 ml-1">@{getCurrencySymbol(assetCurrencies[tx.ticker] || displayCurrency)}{Math.round(tx.priceAtEntry * 100) / 100}</span> : tx.price ? <span className="text-slate-400 ml-1">@{getCurrencySymbol(assetCurrencies[tx.ticker] || displayCurrency)}{tx.price}</span> : ''}</span>
                          <span className="text-slate-400 text-[10px]">{formatShortDate(tx.date)}</span>
                          <button onClick={(e) => { e.stopPropagation(); removeTx(tx); }} className="text-slate-300 dark:text-slate-600 hover:text-rose-400 p-0.5 transition-colors">
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })}
              {/* Bank Account transactions */}
              {hasCashTx && (() => {
                const cashTxs = [...(txByTicker[CASH_TICKER] || [])].reverse(); // newest first
                const cashBalance = cashTxs.reduce((s, tx) => s + (tx.type === 'deposit' ? tx.amount : -tx.amount), 0);
                return (
                  <div className={`space-y-1.5 transition-opacity ${hiddenAssets.has(CASH_TICKER) ? 'opacity-50' : ''}`}>
                    <div className="flex items-center gap-2 mb-1">
                      <Landmark className="w-3.5 h-3.5 text-indigo-400" />
                      <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 flex-1 truncate">Bank Account</p>
                      <button onClick={openDepositModal} className="p-1 rounded-lg bg-indigo-500/20 text-indigo-400 hover:bg-indigo-500/30 transition-colors" title="Deposit">
                        <Plus className="w-3 h-3" />
                      </button>
                      {cashBalance > 0 && (
                        <button onClick={openWithdrawModal} className="p-1 rounded-lg bg-amber-500/20 text-amber-400 hover:bg-amber-500/30 transition-colors" title="Withdraw">
                          <Minus className="w-3 h-3" />
                        </button>
                      )}
                      <button onClick={() => toggleHideAsset(CASH_TICKER)} className={`p-1 rounded-lg transition-colors ${hiddenAssets.has(CASH_TICKER) ? 'bg-amber-500/20 text-amber-400 hover:bg-amber-500/30' : 'bg-slate-600/20 text-slate-500 hover:bg-slate-600/30'}`} title={hiddenAssets.has(CASH_TICKER) ? 'Show in net worth' : 'Hide from net worth'}>
                        {hiddenAssets.has(CASH_TICKER) ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      </button>
                    </div>
                    {cashTxs.map((tx) => (
                      <div key={tx.id} onClick={() => openEditModal(tx)} className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold cursor-pointer transition-all hover:brightness-125 ${tx.type === 'deposit' ? 'bg-indigo-500/10 border-indigo-500/20 text-indigo-600 dark:text-indigo-400' : 'bg-amber-500/10 border-amber-500/20 text-amber-600 dark:text-amber-400'}`}>
                        <span className="uppercase text-[10px] font-black w-14">{tx.type === 'deposit' ? 'deposit' : 'withdraw'}</span>
                        <span className="flex-1 text-slate-700 dark:text-slate-300">{formatCurrency(convertTxAmount(tx))}</span>
                        <span className="text-slate-400 text-[10px]">{formatShortDate(tx.date)}</span>
                        <button onClick={(e) => { e.stopPropagation(); removeTx(tx); }} className="text-slate-300 dark:text-slate-600 hover:text-rose-400 p-0.5 transition-colors">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })()}
              </div>}
            </div>
            )}

          </aside>
          )}

          {/* ── Main ─────────────────────────────────────────────────────── */}
          <main className={`${sidebarOpen && transactions.length > 0 ? 'lg:col-span-8' : 'lg:col-span-12'} space-y-4`}>


            {/* Welcome screen */}
            {transactions.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 sm:py-24 md:py-32 text-center">
                <div className="bg-blue-600 p-4 rounded-2xl shadow-lg shadow-blue-200 dark:shadow-blue-900/40 mb-6">
                  <BarChart3 className="text-white w-10 h-10" />
                </div>
                <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-800 dark:text-slate-100 uppercase mb-3">
                  What I Have
                </h2>
                <p className="text-sm sm:text-base text-slate-500 dark:text-slate-400 max-w-md leading-relaxed mb-8">
                  Track your wealth in one place. Record stock purchases, bank deposits, and watch your net worth grow with real market data.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-lg w-full mb-8">
                  <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-200 dark:border-slate-700">
                    <ShoppingCart className="w-5 h-5 text-emerald-500 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Buy stocks</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">Real prices from Yahoo Finance</p>
                  </div>
                  <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-200 dark:border-slate-700">
                    <Landmark className="w-5 h-5 text-indigo-500 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Track savings</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">Deposits & withdrawals</p>
                  </div>
                  <div className="bg-white dark:bg-slate-800 rounded-2xl p-4 border border-slate-200 dark:border-slate-700">
                    <BarChart3 className="w-5 h-5 text-blue-500 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">See your net worth</p>
                    <p className="text-[10px] text-slate-400 mt-0.5">Charts, stats & insights</p>
                  </div>
                </div>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  Hit <span className="font-bold text-blue-500">New Transaction</span> above to get started, or import a CSV from the <span className="font-bold text-slate-500 dark:text-slate-400">menu</span>.
                </p>
              </div>
            )}

            {/* Chart */}
            {transactions.length > 0 && <div ref={chartRef} className={`bg-white dark:bg-slate-800 p-4 sm:p-6 ${chartsOpen ? 'md:p-8' : ''} rounded-2xl sm:rounded-[2.5rem] shadow-sm border border-slate-200 dark:border-slate-700 ${chartsOpen ? 'h-[380px] sm:h-[450px] md:h-[550px]' : ''} flex flex-col overflow-hidden relative`}>
              <button onClick={() => setChartsOpen(v => !v)} className="w-full flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <BarChart3 className="w-4 h-4" /> Graphs
                </h3>
                <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${chartsOpen ? 'rotate-90' : ''}`} />
              </button>
              {chartsOpen && <>
              <div className="flex flex-wrap justify-between items-start mb-4 sm:mb-8 gap-y-3 relative z-10 mt-4">
                <div>
                  <h2 className="text-base sm:text-2xl font-black tracking-tight text-slate-800 dark:text-slate-100 uppercase">
                    {['Net Worth', 'Performance', 'Transaction History', 'Allocation', 'Deposits vs Value', 'Returns by Asset', 'Asset Price', 'Bank Balance'][chartPage]}
                  </h2>
                  <p className="text-sm text-slate-400 italic font-medium">
                    {chartPage === 3
                      ? (pieMode === 0 ? 'Current portfolio breakdown' : 'Return contribution per asset')
                      : chartPage === 6
                        ? (chartTickers.length > 0 ? `${selectedAssets[chartTickers[priceAssetIdx % chartTickers.length]]?.name || chartTickers[priceAssetIdx % chartTickers.length]} — ${liveQuotes[chartTickers[priceAssetIdx % chartTickers.length]] ? 'live price' : 'historical closing price'}` : 'No assets')
                        : ['Total portfolio value over time', 'Stock returns over time', 'Historical data from Yahoo Finance', '', 'Invested capital vs portfolio value', 'Profit & loss per asset', '', 'Bank account balance over time'][chartPage]}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2" data-share-hide>
                  {chartPage === 1 && convertedChartData.length > 0 && chartTickers.length > 0 && (
                    <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                      {['%', '$'].map((label, i) => (
                        <button
                          key={label}
                          onClick={() => setPerfMode(i)}
                          className={`text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${
                            perfMode === i
                              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                              : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {chartPage === 2 && convertedChartData.length > 0 && chartTickers.length > 0 && (
                    <button
                      onClick={() => setShowMarkers((v) => !v)}
                      className={`text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all whitespace-nowrap ${showMarkers ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-700 text-slate-400'}`}
                    >
                      {showMarkers ? '● Markers On' : '○ Markers Off'}
                    </button>
                  )}
                  {chartPage === 3 && convertedChartData.length > 0 && (
                    <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                      {['Allocation', 'Return'].map((label, i) => (
                        <button
                          key={label}
                          onClick={() => setPieMode(i)}
                          className={`text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${
                            pieMode === i
                              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                              : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                  {chartPage === 6 && convertedChartData.length > 0 && chartTickers.length > 0 && (
                    <button
                      onClick={() => setShowMarkers((v) => !v)}
                      className={`text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all whitespace-nowrap ${showMarkers ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-700 text-slate-400'}`}
                    >
                      {showMarkers ? '● Markers On' : '○ Markers Off'}
                    </button>
                  )}
                  {convertedChartData.length > 0 && convertedStats.length > 0 && (
                    <button
                      onClick={() => {
                        setShareOpen(true);
                      }}
                      className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                      title="Share"
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    onClick={() => {
                      const el = chartRef.current;
                      if (!el) return;
                      if (document.fullscreenElement) {
                        document.exitFullscreen();
                      } else {
                        el.requestFullscreen();
                      }
                    }}
                    className="hidden sm:inline-flex p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                    title="Fullscreen"
                  >
                    {document.fullscreenElement ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                  </button>
                  {convertedChartData.length > 0 && (
                    <div className="flex items-center gap-2">
                      <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                        {Object.keys(CHART_CATEGORIES).map((cat) => (
                          <button
                            key={cat}
                            onClick={() => { setChartCategory(cat); setChartPage(CHART_CATEGORIES[cat][0]); }}
                            className={`text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${
                              chartCategory === cat
                                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                                : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => { const i = categoryPages.indexOf(chartPage); setChartPage(categoryPages[(i - 1 + categoryPages.length) % categoryPages.length]); }}
                          className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className="text-[10px] font-bold text-slate-400 w-8 text-center">{categoryPages.indexOf(chartPage) + 1}/{categoryPages.length}</span>
                        <button
                          onClick={() => { const i = categoryPages.indexOf(chartPage); setChartPage(categoryPages[(i + 1) % categoryPages.length]); }}
                          className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {[0, 1, 2, 4, 6, 7].includes(chartPage) && convertedChartData.length > 0 && (
                <div className="flex flex-wrap gap-1 mb-2 -mt-2 sm:-mt-4" data-share-hide>
                  {CHART_RANGES.map(r => (
                    <button key={r} onClick={() => setChartRange(r)}
                      className={`text-[10px] font-bold px-2 py-1 rounded-lg transition-all ${
                        chartRange === r
                          ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                          : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'
                      }`}>
                      {r}
                    </button>
                  ))}
                </div>
              )}
              {chartPage === 6 && chartTickers.length > 1 && (
              <div className="absolute right-4 sm:right-6 md:right-8 top-[3.5rem] sm:top-[4.25rem] flex items-center gap-1 z-10" data-share-hide>
                  <button
                    onClick={() => setPriceAssetIdx((i) => (i - 1 + chartTickers.length) % chartTickers.length)}
                    className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-[10px] font-bold text-slate-400 w-8 text-center truncate">
                    {chartTickers[priceAssetIdx % chartTickers.length]}
                  </span>
                  <button
                    onClick={() => setPriceAssetIdx((i) => (i + 1) % chartTickers.length)}
                    className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 text-slate-400 transition-all"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
              <div className="flex-1 min-h-0 relative z-10">
                {isSimulating ? (
                  <div className="h-full flex flex-col items-center justify-center text-slate-400 space-y-4">
                    <Loader2 className="w-12 h-12 animate-spin text-blue-500" />
                    <p className="font-bold text-sm">Fetching market data…</p>
                  </div>
                ) : convertedChartData.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-slate-400 space-y-4">
                    <div className="w-20 h-20 bg-slate-50 dark:bg-slate-700 rounded-full flex items-center justify-center shadow-inner">
                      <BarChart3 className="w-10 h-10 text-slate-300" />
                    </div>
                    <div className="text-center">
                      <p className="font-black text-slate-800 dark:text-slate-100 text-lg uppercase tracking-tight">No Data Yet</p>
                      <p className="text-sm">Record purchases to start simulating</p>
                    </div>
                  </div>
                ) : chartPage === 0 ? (() => {
                  // Net Worth — total portfolio value over time
                  const nwTickers = [...new Set(visibleTransactions.map(tx => tx.ticker).filter(t => livePriceCache?.[t]))];
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={filteredChartData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => formatShort(v)} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v, n) => [formatCurrency(v), n]}
labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <Legend iconType="circle" wrapperStyle={{ paddingTop: '30px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', color: dark ? '#94a3b8' : undefined }} onClick={handleLegendClick} />
                        {nwTickers.length > 1 && (
                          <Line type="monotone" dataKey="Total Portfolio" stroke={dark ? '#e2e8f0' : '#3b82f6'} strokeWidth={2} dot={false} hide={hiddenSeries.has('Total Portfolio')} />
                        )}
                        {nwTickers.map((ticker) => {
                          const isCash = ticker === CASH_TICKER;
                          const asset = selectedAssets[ticker];
                          if (!asset) return null;
                          return (
                            <Line
                              key={ticker}
                              type={isCash ? 'stepAfter' : 'monotone'}
                              dataKey={ticker}
                              name={isCash ? 'Bank Account' : `${asset.name} (${ticker})`}
                              stroke={asset.color}
                              strokeWidth={1.5}
                              strokeDasharray={nwTickers.length > 1 ? '4 4' : undefined}
                              dot={false}
                              hide={hiddenSeries.has(ticker)}
                            />
                          );
                        })}
                      </LineChart>
                    </ResponsiveContainer>
                  );
                })()
                : chartPage === 1 ? (() => {
                  // Performance — stock return over time (stocks only)
                  const stockTxs = [...visibleTransactions].filter(tx => tx.type === 'buy' || tx.type === 'sell').sort((a, b) => a.date.localeCompare(b.date));
                  if (stockTxs.length === 0) return (
                    <div className="h-full flex items-center justify-center text-slate-400">
                      <p className="font-bold text-sm">No stock transactions yet</p>
                    </div>
                  );
                  const depositMap = new Map();
                  let cumDeposits = 0;
                  let cumWithdrawals = 0;
                  stockTxs.forEach((tx) => {
                    if (tx.type === 'buy') cumDeposits += convertTxAmount(tx);
                    else cumWithdrawals += convertTxAmount(tx);
                    depositMap.set(tx.date, { deposits: cumDeposits, withdrawals: cumWithdrawals });
                  });
                  let lastDep = 0;
                  let lastWith = 0;
                  const perfData = filteredStockChartData.map((p) => {
                    const d = depositMap.get(p.date);
                    if (d) { lastDep = d.deposits; lastWith = d.withdrawals; }
                    const pv = selectedTickers.filter(t => !hiddenAssets.has(t)).reduce((s, t) => s + (p[t] ?? 0), 0);
                    const pnl = pv + lastWith - lastDep;
                    const pct = lastDep > 0 ? (pnl / lastDep) * 100 : 0;
                    const cSym = getCurrencySymbol(displayCurrency);
                    return { date: p.date, 'Return %': Math.round(pct * 100) / 100, [`Return ${cSym}`]: Math.round(pnl) };
                  }).filter((d) => d['Return %'] !== 0 || d['Return $'] !== 0);
                  const isPct = perfMode === 0;
                  const perfSym = getCurrencySymbol(displayCurrency);
                  const dataKey = isPct ? 'Return %' : `Return ${perfSym}`;
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={perfData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={isPct ? (v) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}%` : (v) => `${v >= 0 ? '+' : ''}${formatCurrency(v)}`} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v) => isPct ? [`${v >= 0 ? '+' : ''}${v.toFixed(2)}%`] : [`${v >= 0 ? '+' : ''}${formatCurrency(v)}`]}
labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <ReferenceLine y={0} stroke={dark ? '#475569' : '#cbd5e1'} strokeWidth={1} />
                        <Area type="monotone" dataKey={dataKey} stroke="#3b82f6" strokeWidth={1.5} dot={false} fill="none" />
                      </AreaChart>
                    </ResponsiveContainer>
                  );
                })()
                : chartPage === 2 ? (() => {
                  // Transaction History — stocks only
                  if (chartTickers.length === 0) return (
                    <div className="h-full flex items-center justify-center text-slate-400">
                      <p className="font-bold text-sm">No stock transactions yet</p>
                    </div>
                  );
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={filteredStockChartData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => formatShort(v)} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v, n) => [formatCurrency(v), n]}
labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <Legend iconType="circle" wrapperStyle={{ paddingTop: '30px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', color: dark ? '#94a3b8' : undefined }} onClick={handleLegendClick} />
                        {chartTickers.map((ticker) => {
                          const asset = selectedAssets[ticker];
                          if (!asset) return null;
                          return (
                            <Line
                              key={ticker}
                              type="monotone"
                              dataKey={ticker}
                              name={`${asset.name} (${ticker})`}
                              stroke={asset.color}
                              strokeWidth={1.5}
                              dot={false}
                              hide={hiddenSeries.has(ticker)}
                            />
                          );
                        })}
                        {showMarkers && assetMarkers.filter(m => !isCashTx(m) && (!chartRangeCutoff || m.chartDate >= chartRangeCutoff)).map((m) => (
                          !hiddenSeries.has(m.ticker) && (
                            <ReferenceDot
                              key={`a-${m.id}`}
                              x={m.chartDate}
                              y={m.value}
                              r={5}
                              fill={m.type === 'buy' ? '#10b981' : '#ef4444'}
                              stroke="#fff"
                              strokeWidth={2}
                              isFront
                            />
                          )
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  );
                })()
                : chartPage === 3 ? (() => {
                  const lastPoint = convertedChartData[convertedChartData.length - 1];
                  let pieData, total, isReturnMode = pieMode === 1;
                  if (!isReturnMode) {
                    const allocTickers = hasCashTx && (lastPoint?.[CASH_TICKER] ?? 0) > 0 ? [...chartTickers, CASH_TICKER] : chartTickers;
                    pieData = allocTickers
                      .map((ticker) => ({
                        name: ticker === CASH_TICKER ? 'Bank Account' : `${selectedAssets[ticker]?.name || ticker} (${ticker})`,
                        value: lastPoint?.[ticker] ?? 0,
                        color: selectedAssets[ticker]?.color || '#94a3b8',
                      }))
                      .filter((d) => d.value > 0)
                      .sort((a, b) => b.value - a.value);
                    total = pieData.reduce((s, d) => s + d.value, 0);
                  } else {
                    pieData = chartTickers
                      .map((ticker) => {
                        const txs = transactions.filter((tx) => tx.ticker === ticker);
                        const deps = txs.reduce((s, tx) => s + (tx.type === 'buy' ? convertTxAmount(tx) : 0), 0);
                        const withs = txs.reduce((s, tx) => s + (tx.type === 'sell' ? convertTxAmount(tx) : 0), 0);
                        const fv = lastPoint?.[ticker] ?? 0;
                        const pnl = fv + withs - deps;
                        return {
                          name: `${selectedAssets[ticker]?.name || ticker} (${ticker})`,
                          value: Math.abs(pnl),
                          rawPnl: pnl,
                          color: pnl >= 0 ? '#10b981' : '#ef4444',
                          assetColor: selectedAssets[ticker]?.color || '#94a3b8',
                        };
                      })
                      .filter((d) => d.value > 0)
                      .sort((a, b) => b.value - a.value);
                    total = pieData.reduce((s, d) => s + d.value, 0);
                  }
                  return pieData.length > 0 ? (
                    <div className="h-full flex items-center">
                      <div className="flex-1 h-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={pieData}
                              cx="50%"
                              cy="50%"
                              innerRadius="55%"
                              outerRadius="85%"
                              paddingAngle={2}
                              dataKey="value"
                              stroke="none"
                              activeIndex={-1}
                              isAnimationActive={false}
                            >
                              {pieData.map((entry, i) => (
                                <Cell key={i} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip
                              contentStyle={{ borderRadius: '16px', border: dark ? '1px solid #e2e8f0' : '1px solid #1e293b', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '12px 16px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                              itemStyle={{ fontSize: '12px', fontWeight: 'bold', color: dark ? '#e2e8f0' : '#1e293b' }}
                              formatter={(v, _name, entry) => {
                                if (isReturnMode) {
                                  const raw = entry.payload.rawPnl;
                                  return [`${raw >= 0 ? '+' : ''}${formatCurrency(raw)}`];
                                }
                                return [formatCurrency(v)];
                              }}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="w-48 space-y-2 pr-2">
                        {pieData.map((d, i) => (
                          <div key={i} className="flex items-center gap-2">
                            <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: isReturnMode ? d.assetColor : d.color }} />
                            <div className="min-w-0 flex-1">
                              <p className="text-[10px] font-bold truncate text-slate-500 dark:text-slate-400">{d.name}</p>
                              {isReturnMode ? (
                                <p className={`text-xs font-black ${d.rawPnl >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                                  {d.rawPnl >= 0 ? '+' : ''}{formatCurrency(d.rawPnl)} <span className="text-slate-400 font-bold">({(d.value / total * 100).toFixed(1)}%)</span>
                                </p>
                              ) : (
                                <p className="text-xs font-black">{formatCurrency(d.value)} <span className="text-slate-400 font-bold">({(d.value / total * 100).toFixed(1)}%)</span></p>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="h-full flex items-center justify-center text-slate-400">
                      <p className="font-bold text-sm">{isReturnMode ? 'No returns to display' : 'No active holdings to display'}</p>
                    </div>
                  );
                })()

                : chartPage === 4 ? (() => {
                  // Deposits vs Value — area chart
                  const sortedTx = [...visibleTransactions].sort((a, b) => a.date.localeCompare(b.date));
                  const depositMap = new Map();
                  let cumDeposits = 0;
                  let cumWithdrawals = 0;
                  sortedTx.forEach((tx) => {
                    if (tx.type === 'buy' || tx.type === 'deposit') cumDeposits += convertTxAmount(tx);
                    else if (tx.type === 'sell' || tx.type === 'withdraw') cumWithdrawals += convertTxAmount(tx);
                    depositMap.set(tx.date, { deposits: cumDeposits, withdrawals: cumWithdrawals });
                  });
                  let lastDep = 0;
                  let lastWith = 0;
                  const areaData = filteredChartData.map((p) => {
                    const d = depositMap.get(p.date);
                    if (d) { lastDep = d.deposits; lastWith = d.withdrawals; }
                    return {
                      date: p.date,
                      'Portfolio Value': p['Total Portfolio'] ?? 0,
                      'Net Invested': Math.max(0, lastDep - lastWith),
                    };
                  });
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={areaData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => formatShort(v)} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v) => [formatCurrency(v)]}
labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <Legend iconType="circle" wrapperStyle={{ paddingTop: '30px', fontSize: '11px', fontWeight: 'bold', color: dark ? '#94a3b8' : undefined }} />
                        <Area type="monotone" dataKey="Portfolio Value" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.15} strokeWidth={1.5} dot={false} />
                        <Area type="stepAfter" dataKey="Net Invested" stroke="#94a3b8" fill="#94a3b8" fillOpacity={0.08} strokeWidth={1.5} strokeDasharray="5 5" dot={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  );
                })()

                : chartPage === 5 ? (() => {
                  // Returns by Asset — bar chart (page 5)
                  const lastPoint = convertedChartData[convertedChartData.length - 1];
                  const barData = chartTickers
                    .map((ticker) => {
                      const txs = transactions.filter((tx) => tx.ticker === ticker);
                      const deposits = txs.reduce((s, tx) => s + (tx.type === 'buy' ? convertTxAmount(tx) : 0), 0);
                      const withdrawals = txs.reduce((s, tx) => s + (tx.type === 'sell' ? convertTxAmount(tx) : 0), 0);
                      const fv = lastPoint?.[ticker] ?? 0;
                      const pnl = fv + withdrawals - deposits;
                      return {
                        name: selectedAssets[ticker]?.name || ticker,
                        ticker,
                        pnl: Math.round(pnl),
                        color: selectedAssets[ticker]?.color || '#94a3b8',
                      };
                    })
                    .sort((a, b) => b.pnl - a.pnl);
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <RBarChart data={barData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="name" tick={{ fontSize: 11, fill: dark ? '#e2e8f0' : '#334155', fontWeight: 700 }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => `${v >= 0 ? '+' : ''}${formatCurrency(v)}`} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v) => [`${v >= 0 ? '+' : ''}${formatCurrency(v)}`, 'P&L']}
                          cursor={{ fill: dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.03)' }} />
                        <ReferenceLine y={0} stroke={dark ? '#475569' : '#cbd5e1'} strokeWidth={1} />
                        <Bar dataKey="pnl" radius={[6, 6, 0, 0]}>
                          {barData.map((entry, i) => (
                            <Cell key={i} fill={entry.pnl >= 0 ? '#10b981' : '#ef4444'} />
                          ))}
                        </Bar>
                      </RBarChart>
                    </ResponsiveContainer>
                  );
                })()

                : chartPage === 7 ? (() => {
                  // Bank Balance — step line chart
                  if (!hasCashTx || hiddenAssets.has(CASH_TICKER)) return (
                    <div className="h-full flex items-center justify-center text-slate-400">
                      <p className="font-bold text-sm">{hiddenAssets.has(CASH_TICKER) ? 'Bank account hidden from net worth' : 'No bank transactions yet'}</p>
                    </div>
                  );
                  const bankColor = selectedAssets[CASH_TICKER]?.color || '#6366f1';
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={filteredChartData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => formatShort(v)} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v) => [formatCurrency(v), 'Bank Balance']}
labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <Area type="stepAfter" dataKey={CASH_TICKER} name="Bank Balance" stroke={bankColor} fill={bankColor} fillOpacity={0.12} strokeWidth={1.5} dot={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  );
                })()
                : (() => {
                  // Asset Price — line chart (page 6)
                  const ticker = chartTickers[priceAssetIdx % chartTickers.length];
                  if (!ticker || !livePriceCache?.[ticker]) return (
                    <div className="h-full flex items-center justify-center text-slate-400">
                      <p className="font-bold text-sm">No price data available</p>
                    </div>
                  );
                  const asset = selectedAssets[ticker];
                  const allPriceData = livePriceCache[ticker];
                  // Scope the time window to this asset's transactions (earliest tx − 30 days)
                  const tickerTxs = transactions.filter((tx) => tx.ticker === ticker);
                  const earliestTx = tickerTxs.reduce((min, tx) => tx.date < min ? tx.date : min, tickerTxs[0]?.date || '');
                  const windowStart = new Date(earliestTx);
                  windowStart.setDate(windowStart.getDate() - 30);
                  const windowStartStr = windowStart.toISOString().split('T')[0];
                  const minDate = chartRangeCutoff && chartRangeCutoff > windowStartStr ? chartRangeCutoff : windowStartStr;
                  const priceData = allPriceData.filter((p) => p.date >= minDate);
                  const dateIdx = new Map(priceData.map((p, i) => [p.date, i]));
                  const tickerTxMarkers = tickerTxs
                    .map((tx) => {
                      let idx = dateIdx.get(tx.date);
                      if (idx == null) idx = priceData.findIndex((p) => p.date >= tx.date);
                      if (idx == null || idx < 0) return null;
                      return { ...tx, chartDate: priceData[idx].date, price: priceData[idx].price };
                    })
                    .filter(Boolean);
                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={priceData} margin={{ top: 10, right: 30, left: 10, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="5 5" vertical={false} stroke={dark ? '#334155' : '#f1f5f9'} />
                        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false} minTickGap={60}
                          tickFormatter={(v) => new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short' })} />
                        <YAxis tick={{ fontSize: 10, fill: '#94a3b8', fontWeight: 600 }} axisLine={false} tickLine={false}
                          tickFormatter={(v) => `${getCurrencySymbol(assetCurrencies[ticker] || 'USD')}${v.toLocaleString()}`}
                          domain={['auto', 'auto']} />
                        <Tooltip
                          contentStyle={{ borderRadius: '24px', border: 'none', boxShadow: '0 25px 50px -12px rgb(0 0 0 / 0.25)', padding: '20px', backgroundColor: dark ? '#1e293b' : '#fff', color: dark ? '#e2e8f0' : undefined }}
                          itemStyle={{ fontSize: '11px', fontWeight: 'bold' }}
                          formatter={(v) => [`${getCurrencySymbol(assetCurrencies[ticker] || 'USD')}${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, 'Price']}
                          labelFormatter={(l) => new Date(l).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} />
                        <Area type="monotone" dataKey="price" stroke={asset?.color || '#3b82f6'} strokeWidth={1.5} fill={asset?.color || '#3b82f6'} fillOpacity={0.1} dot={false} />
                        {showMarkers && tickerTxMarkers.map((m) => (
                          <ReferenceDot
                            key={`price-${m.id}`}
                            x={m.chartDate}
                            y={m.price}
                            r={5}
                            fill={m.type === 'buy' ? '#10b981' : '#ef4444'}
                            stroke="#fff"
                            strokeWidth={2}
                            isFront
                          />
                        ))}
                      </AreaChart>
                    </ResponsiveContainer>
                  );
                })()}
              </div>
              </>}
            </div>}

            {/* Stats Cards */}
            {convertedStats.length > 0 && (() => {
              const portfolio = convertedStats.find((s) => s.isPortfolio);
              const assets = convertedStats.filter((s) => !s.isPortfolio);
              // Compute YTD % for all tickers + portfolio
              const ytdMap = {};
              if (convertedChartData.length > 0) {
                const yearStart = `${new Date().getFullYear()}-01-01`;
                const startEntry = convertedChartData.find(p => p.date >= yearStart);
                if (startEntry) {
                  const lastEntry = convertedChartData[convertedChartData.length - 1];
                  for (const key of Object.keys(startEntry)) {
                    if (key === 'date') continue;
                    const sv = startEntry[key] ?? 0;
                    const ev = lastEntry[key] ?? 0;
                    if (sv > 0) ytdMap[key] = (ev - sv) / sv;
                  }
                }
              }
              const portfolioYtd = ytdMap['Total Portfolio'] ?? null;
              return (
                <div ref={statsRef} className={`bg-white dark:bg-slate-800 p-4 sm:p-6 ${statsOpen ? 'md:p-8' : ''} rounded-2xl sm:rounded-[2.5rem] shadow-sm border border-slate-200 dark:border-slate-700`}>
                  <button onClick={() => setStatsOpen(v => !v)} className="w-full flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 flex items-center gap-2">
                      <DollarSign className="w-4 h-4" /> Stats
                    </h3>
                    <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${statsOpen ? 'rotate-90' : ''}`} />
                  </button>
                  {statsOpen && <div className="space-y-6 mt-4">
                  {portfolio && (
                    <div className="p-4 sm:p-6 rounded-2xl sm:rounded-[2rem] border bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white border-slate-200 dark:border-slate-800 shadow-sm dark:shadow-2xl transition-all hover:translate-y-[-4px]">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                          <div className="px-2 py-1 rounded text-[10px] font-black uppercase tracking-widest bg-blue-600 text-white w-fit mb-2">Combined</div>
                          <p className="text-2xl sm:text-3xl font-black tracking-tight">{formatCurrency(portfolio.finalValue)}</p>
                          <p className="text-xs font-bold text-slate-500 dark:text-slate-400 mt-1">Total Portfolio</p>
                        </div>
                        {portfolioYtd != null && (
                          <div className="text-center">
                            <p className={`text-xl font-black ${portfolioYtd >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                              {portfolioYtd >= 0 ? '+' : ''}{formatPercent(portfolioYtd)}
                            </p>
                            <p className="text-[10px] font-bold text-slate-500 uppercase">YTD</p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  {assets.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                      {assets.map((stat, idx) => {
                        const isCash = stat.ticker === CASH_TICKER;
                        const ytdPct = ytdMap[stat.ticker] ?? null;
                        const _prices = livePriceCache?.[stat.ticker];
                        const rawPrice = _prices?.[_prices.length - 1]?.price;
                        const rawPrev = _prices?.length >= 2 ? _prices[_prices.length - 2]?.price : null;
                        const latestDate = _prices?.[_prices.length - 1]?.date || TODAY;
                        const fxRate = getConversionRate(assetCurrencies[stat.ticker] || 'USD', latestDate);
                        const currentPrice = rawPrice != null ? rawPrice * fxRate : null;
                        const prevClose = rawPrev != null ? rawPrev * fxRate : null;
                        const priceUp = prevClose != null && currentPrice != null ? currentPrice >= prevClose : true;
                        return (
                        <div key={idx} className={`p-4 sm:p-6 rounded-2xl sm:rounded-[2rem] border bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 shadow-sm transition-all hover:translate-y-[-4px] ${hiddenAssets.has(stat.ticker) ? 'opacity-50' : ''}`}>
                          <div className="flex justify-between items-center mb-4 gap-2">
                            <div className="px-2 py-1 rounded text-[10px] font-black uppercase tracking-widest bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 truncate min-w-0">
                              {displayTicker(stat.ticker)}
                            </div>
                            {!isCash && currentPrice != null && (
                              <span className={`text-xs font-black shrink-0 whitespace-nowrap ${priceUp ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{getCurrencySymbol(displayCurrency)}{currentPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                            )}
                          </div>
                          <h4 className="text-xs font-bold mb-1 truncate text-slate-500 dark:text-slate-400">
                            {isCash ? 'Bank Account' : stat.name}
                          </h4>
                          <p className="text-2xl font-black tracking-tight">{formatCurrency(stat.finalValue)}</p>
                          {!isCash && (
                            <div className="mt-2 flex flex-wrap gap-3 text-[10px] font-bold">
                              {currentShares[stat.ticker] != null && (
                              <span className="text-blue-500 dark:text-blue-400">{currentShares[stat.ticker] < 1 ? currentShares[stat.ticker].toFixed(4) : currentShares[stat.ticker].toFixed(2)} shares</span>
                              )}
                              {ytdPct != null && (
                                <span className={`${ytdPct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{ytdPct >= 0 ? '+' : ''}{formatPercent(ytdPct)} YTD</span>
                              )}
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>}
                </div>
              );
            })()}

          </main>
        </div>

        {/* Summary Table — full width */}
        {convertedStats.length > 0 && (
          <div ref={tableRef} className="bg-white dark:bg-slate-800 rounded-2xl sm:rounded-[2.5rem] shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden">
            <div className="p-4 sm:p-6">
              <button onClick={() => setSummaryOpen(v => !v)} className="w-full flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <History className="w-4 h-4" /> Summary
                </h3>
                <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${summaryOpen ? 'rotate-90' : ''}`} />
              </button>
            </div>
            {summaryOpen && <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[700px]">
                <thead className="text-slate-400 text-[10px] font-black uppercase tracking-widest bg-slate-50/50 dark:bg-slate-800/50">
                  <tr>
                    <th className="px-4 sm:px-8 py-3 sm:py-4">Asset</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Shares</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Deposits</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Withdrawals</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Balance</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Return</th>
                    <th className="px-4 sm:px-8 py-3 sm:py-4 text-right">Ann. Return</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {convertedStats.filter((s) => !s.isPortfolio && !hiddenAssets.has(s.ticker)).map((stat, idx) => (
                    <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">
                      <td className="px-4 sm:px-8 py-4 sm:py-6">
                        <div className="flex items-center gap-3 sm:gap-4">
                          <div className="w-3 h-3 rounded-full shadow-sm" style={{ backgroundColor: stat.color }} />
                          <span className="font-black text-sm">{stat.name} ({displayTicker(stat.ticker)})</span>
                        </div>
                      </td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right font-bold text-sm text-blue-600 dark:text-blue-400">
                        {stat.ticker !== CASH_TICKER && currentShares[stat.ticker] != null
                          ? (currentShares[stat.ticker] < 1 ? currentShares[stat.ticker].toFixed(4) : currentShares[stat.ticker].toFixed(2))
                          : '—'}
                      </td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right font-bold text-sm">{formatCurrency(stat.totalDeposits)}</td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right font-bold text-sm">{formatCurrency(stat.totalWithdrawals)}</td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right font-black text-sm text-blue-600 dark:text-blue-400">{formatCurrency(stat.finalValue)}</td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right">
                        {stat.ticker === CASH_TICKER ? (
                          <span className="font-bold text-sm text-slate-400">—</span>
                        ) : (
                          <span className={`font-black text-sm ${(stat.finalValue + stat.totalWithdrawals - stat.totalDeposits) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {(stat.finalValue + stat.totalWithdrawals - stat.totalDeposits) >= 0 ? '+' : ''}{formatCurrency(stat.finalValue + stat.totalWithdrawals - stat.totalDeposits)}
                            {stat.totalDeposits > 0 ? (
                              <span className="text-xs font-normal text-slate-400 ml-1">({(stat.finalValue + stat.totalWithdrawals - stat.totalDeposits) >= 0 ? '+' : ''}{formatPercent((stat.finalValue + stat.totalWithdrawals - stat.totalDeposits) / stat.totalDeposits)})</span>
                            ) : (
                              <span className="text-xs font-normal text-slate-400 ml-1">(—)</span>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-4 sm:px-8 py-4 sm:py-6 text-right font-bold text-sm text-slate-500 dark:text-slate-400">{stat.ticker === CASH_TICKER ? '—' : formatPercent(stat.annualizedReturn)}</td>
                    </tr>
                  ))}
                  {convertedStats.find((s) => s.isPortfolio) && (() => {
                    const p = convertedStats.find((s) => s.isPortfolio);
                    return (
                      <tr className="bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-white border-t border-slate-200 dark:border-slate-800">
                        <td className="px-4 sm:px-8 py-6 sm:py-10 font-black rounded-bl-2xl sm:rounded-bl-[2.5rem]">Portfolio Total</td>
                        <td className="px-4 sm:px-8 py-6 sm:py-10 text-right font-bold"></td>
                        <td className="px-4 sm:px-8 py-6 sm:py-10 text-right font-bold">{formatCurrency(p.totalDeposits)}</td>
                        <td className="px-4 sm:px-8 py-6 sm:py-10 text-right font-bold">{formatCurrency(p.totalWithdrawals)}</td>
                        <td className="px-4 sm:px-8 py-6 sm:py-10 text-right font-black text-blue-600 dark:text-blue-400 text-lg">{formatCurrency(p.finalValue)}</td>
                        <td className={`px-4 sm:px-8 py-6 sm:py-10 text-right font-black text-lg ${(p.finalValue + p.totalWithdrawals - p.totalDeposits) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                          {(p.finalValue + p.totalWithdrawals - p.totalDeposits) >= 0 ? '+' : ''}{formatCurrency(p.finalValue + p.totalWithdrawals - p.totalDeposits)}
                          <span className="text-xs font-normal text-slate-500 dark:text-slate-400 ml-1">({(p.finalValue + p.totalWithdrawals - p.totalDeposits) >= 0 ? '+' : ''}{formatPercent((p.finalValue + p.totalWithdrawals - p.totalDeposits) / p.totalDeposits)})</span>
                        </td>
                        <td className="px-4 sm:px-8 py-6 sm:py-10 text-right font-bold rounded-br-2xl sm:rounded-br-[2.5rem]">{formatPercent(p.annualizedReturn)}</td>
                      </tr>
                    );
                  })()}
                </tbody>
              </table>
            </div>}
          </div>
        )}
      </div>

      {/* ── New Transaction Modal ─────────────────────────────────────────── */}
      {addTxOpen && !modalMode && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={() => setAddTxOpen(false)}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-sm mx-4 p-6 space-y-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2">
                New Transaction
              </h3>
              <button onClick={() => setAddTxOpen(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            {user && portfolios.length > 1 && (
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5">Portfolio</p>
                <div className="flex flex-wrap gap-1.5">
                  {portfolios.map((p) => (
                    <button key={p.id} onClick={() => setModalPortfolioId(p.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${(modalPortfolioId || portfolioId) === p.id ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'}`}>
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {/* Quick Add */}
            <div className="space-y-1.5">
<p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Describe your transaction</p>
            <div className="relative">
              <Sparkles className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-violet-400" />
              <input
                type="text"
                value={quickAddText}
                onChange={(e) => setQuickAddText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && quickAddText.trim() && handleQuickAdd()}
                placeholder='e.g. bought google 1/1/2025 $1000'
                disabled={quickAddStatus === 'processing'}
                className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 pl-10 pr-12 text-sm font-medium focus:ring-2 focus:ring-violet-500 outline-none transition-all placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:opacity-60"
              />
              <button
                onClick={() => setQuickAddVerify((v) => !v)}
                className={`absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-lg transition-colors ${quickAddVerify ? 'text-violet-500 hover:text-violet-600' : 'text-slate-300 hover:text-slate-400'}`}
                title="Verify transactions before adding"
              >
                {quickAddStatus === 'processing'
                  ? <Loader2 className="w-4 h-4 animate-spin" />
                  : <ShieldCheck className="w-4 h-4" />}
              </button>
            </div>
            <p className="text-[10px] leading-relaxed text-slate-400 dark:text-slate-500">
              Sends your prompt, current date, and each selected holding's ticker, name, and current value in that holding's native currency (hidden holdings are sent with value 0; the bank balance is sent as `_CASH`) to OpenAI.
            </p>
            </div>
            {quickAddPreview && (
              <div className={`flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl border text-xs font-bold ${
                quickAddPreview.type === 'buy' ? 'bg-emerald-50 dark:bg-emerald-950 border-emerald-200 text-emerald-700'
                : quickAddPreview.type === 'deposit' ? 'bg-indigo-50 dark:bg-indigo-950 border-indigo-200 text-indigo-700'
                : quickAddPreview.type === 'withdraw' ? 'bg-amber-50 dark:bg-amber-950 border-amber-200 text-amber-700'
                : 'bg-rose-50 dark:bg-rose-950 border-rose-200 text-rose-700'
              }`}>
                <span className="uppercase text-[10px] font-black">{quickAddPreview.type}</span>
                <span className="flex-1 truncate min-w-[60px]">{quickAddPreview.ticker === CASH_TICKER ? 'Bank Account' : `${quickAddPreview.name} (${quickAddPreview.ticker})`}</span>
                <span>{formatCurrency(quickAddPreview.amount)}</span>
                <span className="text-slate-400 text-[10px]">{formatShortDate(quickAddPreview.date)}</span>
                <button onClick={confirmQuickAdd} className="p-1 rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors" title="Confirm">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => setQuickAddPreview(null)} className="p-1 rounded-lg bg-slate-200 text-slate-500 hover:bg-slate-300 transition-colors" title="Cancel">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {quickAddStatus && quickAddStatus.startsWith('error') && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold bg-rose-50 dark:bg-rose-950 text-rose-700">
                <AlertCircle className="w-3 h-3 shrink-0" />
                {quickAddStatus.split(':').slice(1).join(':')}
              </div>
            )}
            <div className="border-t border-slate-100 dark:border-slate-700" />
            <div className="space-y-4">
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Stocks</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => { setAddTxOpen(false); openBuyModal(); }}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950 border border-emerald-100 dark:border-emerald-900 hover:bg-emerald-100 dark:hover:bg-emerald-900 transition-all active:scale-95"
                  >
                    <div className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center shadow">
                      <ShoppingCart className="w-4 h-4 text-white" />
                    </div>
                    <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Buy</span>
                  </button>
                  <button
                    onClick={() => { setAddTxOpen(false); openSellModal(); }}
                    disabled={ownedTickers.length === 0}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950 border border-rose-100 dark:border-rose-900 hover:bg-rose-100 dark:hover:bg-rose-900 transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <div className="w-8 h-8 rounded-lg bg-rose-600 flex items-center justify-center shadow">
                      <HandCoins className="w-4 h-4 text-white" />
                    </div>
                    <span className="text-xs font-bold text-rose-700 dark:text-rose-400">Sell</span>
                  </button>
                </div>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">Bank</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => { setAddTxOpen(false); openDepositModal(); }}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950 border border-indigo-100 dark:border-indigo-900 hover:bg-indigo-100 dark:hover:bg-indigo-900 transition-all active:scale-95"
                  >
                    <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center shadow">
                      <Landmark className="w-4 h-4 text-white" />
                    </div>
                    <span className="text-xs font-bold text-indigo-700 dark:text-indigo-400">Deposit</span>
                  </button>
                  <button
                    onClick={() => { setAddTxOpen(false); openWithdrawModal(); }}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950 border border-amber-100 dark:border-amber-900 hover:bg-amber-100 dark:hover:bg-amber-900 transition-all active:scale-95"
                  >
                    <div className="w-8 h-8 rounded-lg bg-amber-600 flex items-center justify-center shadow">
                      <Landmark className="w-4 h-4 text-white" />
                    </div>
                    <span className="text-xs font-bold text-amber-700 dark:text-amber-400">Withdraw</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Buy Modal ────────────────────────────────────────────────────── */}
      {modalMode === 'buy' && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-4 max-h-[70vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-emerald-600 flex items-center gap-2">
                <ShoppingCart className="w-4 h-4" /> Record Purchase
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 dark:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            {user && portfolios.length > 1 && (
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5">Portfolio</p>
                <div className="flex flex-wrap gap-1.5">
                  {portfolios.map((p) => (
                    <button key={p.id} onClick={() => setModalPortfolioId(p.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${(modalPortfolioId || portfolioId) === p.id ? 'bg-emerald-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'}`}>
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {stagedAsset ? (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950 border border-emerald-100 dark:border-emerald-900">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm font-black text-[10px] bg-emerald-500">
                      {stagedAsset.symbol.slice(0, 3)}
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-base font-black truncate">{stagedAsset.name}</h4>
                      <p className="text-[10px] font-bold text-emerald-600 uppercase">{stagedAsset.symbol}</p>
                    </div>
                  </div>
                </div>
                <div className="space-y-3">
                  <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                    {['amount', 'shares'].map((mode) => (
                      <button key={mode} onClick={() => {
                        setModalInputMode(mode);
                        if (mode === 'shares') { setModalAmount(0); if (!priceTouched) setModalPrice(null); }
                      }}
                        className={`flex-1 text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${modalInputMode === mode ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'}`}>
                        {mode === 'amount' ? 'Amount' : 'Shares'}
                      </button>
                    ))}
                  </div>
                  {modalInputMode === 'amount' ? (
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Amount</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-bold">{getCurrencySymbol(displayCurrency)}</span>
                        <input type="number" value={modalAmount} onChange={(e) => {
                          const value = e.target.value;
                          const numValue = Number(value);
                          if (value !== '' && !isNaN(numValue) && isFinite(numValue) && numValue >= 0) {
                            setModalAmount(numValue);
                          } else if (value === '') {
                            setModalAmount(0);
                          }
                        }}
                          className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 pl-8 pr-3 text-lg font-black focus:ring-2 focus:ring-emerald-500 outline-none" />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Number of Shares</label>
                      <input type="number" value={modalShares} onChange={(e) => {
                        const v = e.target.value;
                        if (v === '') { setModalShares(''); return; }
                        const n = Number(v);
                        if (!isNaN(n) && isFinite(n) && n >= 0) setModalShares(v);
                      }}
                        step="any" placeholder="0"
                        className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 px-3 text-lg font-black focus:ring-2 focus:ring-emerald-500 outline-none" />
                    </div>
                  )}
                  <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Purchase Date</label>
                    <input type="date" value={modalDate} onChange={(e) => setModalDate(e.target.value)}
                      className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-2.5 px-3 text-xs font-bold text-slate-600 dark:text-slate-300 focus:ring-2 focus:ring-emerald-500 outline-none" />
                  </div>
                  <IntradayPricePicker ticker={stagedAsset.symbol} date={modalDate} price={modalPrice} onPriceChange={handleModalPriceChange} accentColor="emerald" />
                  {modalInputMode === 'shares' && Number(modalShares) > 0 && modalAmount > 0 && (
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950 border border-emerald-100 dark:border-emerald-900">
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Total</span>
                        <span className="text-lg font-black text-emerald-600 dark:text-emerald-400">{formatCurrency(modalAmount)}</span>
                      </div>
                    </div>
                  )}
                </div>
                {editError && <p className="text-xs font-bold text-rose-500">{editError}</p>}
                <div className="flex gap-3 pt-2">
                  <button onClick={() => setStagedAsset(null)} className="flex-1 py-3 rounded-2xl font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all">Back</button>
                  <button onClick={() => { if (addBuy(stagedAsset.symbol, stagedAsset.name)) closeModal(); }}
                    disabled={modalInputMode === 'shares' ? !sharesModeInputValid(modalShares, modalPrice) : modalAmount <= 0}
                    className="flex-1 py-3 rounded-2xl font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 shadow-lg transition-all active:scale-95">
                    Record
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input type="text" placeholder="Search (Google, BTC, Amazon)..." value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)} autoFocus
                    className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3.5 pl-10 pr-4 text-sm font-medium focus:ring-2 focus:ring-emerald-500 outline-none shadow-inner transition-all" />
                  {isSearching && <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-emerald-500 animate-spin" />}
                </div>
                <div className="flex-1 overflow-y-auto space-y-4 pr-1 custom-scrollbar pb-2">
                  {isSearching && (
                    <div className="space-y-3">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-700 border border-slate-100 dark:border-slate-800 flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-slate-200 dark:bg-slate-600 animate-pulse" />
                          <div className="flex-1 space-y-2">
                            <div className="h-3 w-2/3 bg-slate-200 dark:bg-slate-600 rounded animate-pulse" />
                            <div className="h-2 w-1/2 bg-slate-100 dark:bg-slate-700 rounded animate-pulse" />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {!isSearching && searchResults.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600 px-1">Results</p>
                      {searchResults.map((r) => (
                        <div key={r.symbol} className="p-4 rounded-2xl bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-800 shadow-sm transition-all hover:border-emerald-200 hover:shadow-md">
                          <div className="flex justify-between items-start">
                            <div className="flex items-center gap-3">
                              <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm font-black text-[10px] bg-slate-400">
                                {r.symbol.slice(0, 3)}
                              </div>
                              <div className="min-w-0">
                                <h4 className="text-xs font-black truncate">{r.name}</h4>
                                <p className="text-[10px] font-bold text-slate-400 uppercase">{r.symbol} · {r.type || 'N/A'}</p>
                              </div>
                            </div>
                            <button
                              onClick={() => setStagedAsset({ symbol: r.symbol, name: r.name })}
                              className="p-2 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 shadow-lg transition-all active:scale-90"
                            >
                              <ShoppingCart className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {fetchError && !isSearching && (
                    <div className="p-4 bg-rose-50 dark:bg-rose-950 border border-rose-100 dark:border-rose-900 rounded-2xl text-rose-600 text-[10px] font-bold flex items-center gap-2">
                      <AlertCircle className="w-3 h-3 shrink-0" /> {fetchError}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Sell Modal ───────────────────────────────────────────────────── */}
      {modalMode === 'sell' && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-rose-600 flex items-center gap-2">
                <HandCoins className="w-4 h-4" /> Record Sale
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 dark:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            {user && portfolios.length > 1 && (
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5">Portfolio</p>
                <div className="flex flex-wrap gap-1.5">
                  {portfolios.map((p) => (
                    <button key={p.id} onClick={() => setModalPortfolioId(p.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${(modalPortfolioId || portfolioId) === p.id ? 'bg-rose-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'}`}>
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {sellTicker ? (() => {
              const entry = convertedChartData.findLast((p) => p.date <= modalDate);
              const availableBalance = entry?.[sellTicker] ?? 0;
              const sharesEntry = chartData.findLast((p) => p.date <= modalDate);
              const availableShares = sharesEntry?.[sellTicker + '_units'] ?? 0;
              return (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950 border border-rose-100 dark:border-rose-900">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm font-black text-[10px] bg-rose-500">
                      {sellTicker.slice(0, 3)}
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-base font-black truncate">{selectedAssets[sellTicker]?.name}</h4>
                      <p className="text-[10px] font-bold text-rose-500 uppercase">{sellTicker} · {modalInputMode === 'shares'
                        ? `Available: ${availableShares < 1 ? availableShares.toFixed(4) : availableShares.toFixed(2)} shares`
                        : `Available: ${formatCurrency(Math.max(0, availableBalance))}`}</p>
                    </div>
                  </div>
                </div>
                <div className="space-y-3">
                  <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                    {['amount', 'shares'].map((mode) => (
                      <button key={mode} onClick={() => setModalInputMode(mode)}
                        className={`flex-1 text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${modalInputMode === mode ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'}`}>
                        {mode === 'amount' ? 'Amount' : 'Shares'}
                      </button>
                    ))}
                  </div>
                  {modalInputMode === 'amount' ? (
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Sale Amount</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-bold">{getCurrencySymbol(displayCurrency)}</span>
                        <input type="number" value={modalAmount} onChange={(e) => {
                          const value = e.target.value;
                          const numValue = Number(value);
                          if (value !== '' && !isNaN(numValue) && isFinite(numValue) && numValue >= 0) {
                            setModalAmount(numValue);
                          } else if (value === '') {
                            setModalAmount(0);
                          }
                        }}
                          className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 pl-8 pr-3 text-lg font-black focus:ring-2 focus:ring-rose-500 outline-none" />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Number of Shares</label>
                      <input type="number" value={modalShares} onChange={(e) => {
                        const v = e.target.value;
                        if (v === '') { setModalShares(''); return; }
                        const n = Number(v);
                        if (!isNaN(n) && isFinite(n) && n >= 0) setModalShares(v);
                      }}
                        step="any" placeholder="0"
                        className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 px-3 text-lg font-black focus:ring-2 focus:ring-rose-500 outline-none" />
                    </div>
                  )}
                  <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Sale Date</label>
                    <input type="date" value={modalDate} onChange={(e) => setModalDate(e.target.value)}
                      min={(() => {
                        const buys = (txByTicker[sellTicker] || []).filter((tx) => tx.type === 'buy');
                        return buys.length > 0 ? buys[0].date : undefined;
                      })()}
                      className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-2.5 px-3 text-xs font-bold text-slate-600 dark:text-slate-300 focus:ring-2 focus:ring-rose-500 outline-none" />
                  </div>
                  <IntradayPricePicker ticker={sellTicker} date={modalDate} price={modalPrice} onPriceChange={handleModalPriceChange} accentColor="rose" />
                  {modalInputMode === 'shares' && Number(modalShares) > 0 && modalAmount > 0 && (
                    <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950 border border-rose-100 dark:border-rose-900">
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Total</span>
                        <span className="text-lg font-black text-rose-600 dark:text-rose-400">{formatCurrency(modalAmount)}</span>
                      </div>
                    </div>
                  )}
                </div>
                {editError && <p className="text-xs font-bold text-rose-500">{editError}</p>}
                <div className="flex gap-3 pt-2">
                  <button onClick={() => setSellTicker(null)} className="flex-1 py-3 rounded-2xl font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all">Back</button>
                  <button onClick={() => { if (addSell(sellTicker)) closeModal(); }}
                    disabled={modalInputMode === 'shares'
                      ? (!sharesModeInputValid(modalShares, modalPrice) || Number(modalShares) > availableShares)
                      : (modalAmount <= 0 || modalAmount > availableBalance)}
                    className="flex-1 py-3 rounded-2xl font-bold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-40 shadow-lg transition-all active:scale-95">
                    Record
                  </button>
                </div>
              </div>
              );
            })() : (
              <div className="space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-rose-500 px-1">Select asset to record sale</p>
                {ownedTickers.map((ticker) => {
                  const asset = selectedAssets[ticker];
                  if (!asset) return null;
                  return (
                    <button key={ticker} onClick={() => { setSellTicker(ticker); setModalDate(TODAY); }}
                      className="w-full p-4 rounded-2xl bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-800 shadow-sm transition-all hover:border-rose-200 hover:shadow-md flex items-center gap-3 text-left">
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm font-black text-[10px]" style={{ backgroundColor: asset.color }}>
                        {ticker.slice(0, 3)}
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-black truncate">{asset.name}</h4>
                        <p className="text-[10px] font-bold text-slate-400 uppercase">{ticker}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Bank Deposit / Withdraw Modal ─────────────────────────────── */}
      {(modalMode === 'deposit' || modalMode === 'withdraw') && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-sm mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-bold uppercase tracking-widest flex items-center gap-2 ${modalMode === 'deposit' ? 'text-indigo-600' : 'text-amber-600'}`}>
                <Landmark className="w-4 h-4" /> {modalMode === 'deposit' ? 'Bank Deposit' : 'Bank Withdrawal'}
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            {user && portfolios.length > 1 && (
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5">Portfolio</p>
                <div className="flex flex-wrap gap-1.5">
                  {portfolios.map((p) => (
                    <button key={p.id} onClick={() => setModalPortfolioId(p.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${(modalPortfolioId || portfolioId) === p.id ? (modalMode === 'deposit' ? 'bg-indigo-600 text-white' : 'bg-amber-600 text-white') : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'}`}>
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-3">
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Amount</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-bold">{getCurrencySymbol(displayCurrency)}</span>
                  <input type="number" value={modalAmount} onChange={(e) => {
                    const value = e.target.value;
                    const numValue = Number(value);
                    if (value !== '' && !isNaN(numValue) && isFinite(numValue) && numValue >= 0) {
                      setModalAmount(numValue);
                    } else if (value === '') {
                      setModalAmount(0);
                    }
                  }}
                    autoFocus
                    className={`w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 pl-8 pr-3 text-lg font-black focus:ring-2 outline-none ${modalMode === 'deposit' ? 'focus:ring-indigo-500' : 'focus:ring-amber-500'}`} />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Date</label>
                <input type="date" value={modalDate} onChange={(e) => setModalDate(e.target.value)}
                  className={`w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-2.5 px-3 text-xs font-bold text-slate-600 dark:text-slate-300 focus:ring-2 outline-none ${modalMode === 'deposit' ? 'focus:ring-indigo-500' : 'focus:ring-amber-500'}`} />
              </div>
            </div>
            <div className="flex gap-3 pt-2">
              <button onClick={closeModal} className="flex-1 py-3 rounded-2xl font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all">Cancel</button>
              <button onClick={() => { addCashTx(modalMode); closeModal(); }} disabled={modalAmount <= 0}
                className={`flex-1 py-3 rounded-2xl font-bold text-white shadow-lg transition-all active:scale-95 disabled:opacity-40 ${modalMode === 'deposit' ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-amber-600 hover:bg-amber-700'}`}>
                Record
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Edit Modal ──────────────────────────────────────────────────── */}
      {modalMode === 'edit' && editingTx && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2">
                <Pencil className="w-4 h-4" /> Edit Transaction
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 dark:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            {user && portfolios.length > 1 && (
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5">Portfolio</p>
                <div className="flex flex-wrap gap-1.5">
                  {portfolios.map((p) => (
                    <button key={p.id} onClick={() => setModalPortfolioId(p.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${(modalPortfolioId || portfolioId) === p.id ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-600'}`}>
                      {p.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="p-4 rounded-2xl bg-blue-50 dark:bg-blue-950 border border-blue-100 dark:border-blue-900">
              <div className="flex items-center gap-3">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm font-black text-[10px] ${editingTx.type === 'buy' ? 'bg-emerald-500' : 'bg-rose-500'}`}>
                  {displayTicker(editingTx.ticker).slice(0, 3)}
                </div>
                <div className="min-w-0">
                  <h4 className="text-base font-black truncate">{selectedAssets[editingTx.ticker]?.name}</h4>
                  <p className={`text-[10px] font-bold uppercase ${editingTx.type === 'buy' ? 'text-emerald-600' : 'text-rose-600'}`}>{editingTx.type} · {displayTicker(editingTx.ticker)}</p>
                </div>
              </div>
            </div>
            <div className="space-y-3">
              {editingTx.ticker !== CASH_TICKER && (
                <div className="flex bg-slate-100 dark:bg-slate-700 rounded-xl p-0.5">
                  {['amount', 'shares'].map((mode) => (
                    <button key={mode} onClick={() => {
                      setModalInputMode(mode);
                      // Keep the pre-computed shares for the edited transaction (set in openEditModal).
                      if (mode === 'shares' && !modalShares && !priceTouched) { setModalAmount(0); setModalPrice(null); }
                    }}
                      className={`flex-1 text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-xl transition-all ${modalInputMode === mode ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-600 dark:hover:text-slate-200'}`}>
                      {mode === 'amount' ? 'Amount' : 'Shares'}
                    </button>
                  ))}
                </div>
              )}
              {modalInputMode === 'amount' || editingTx.ticker === CASH_TICKER ? (
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Amount</label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm font-bold">{getCurrencySymbol(displayCurrency)}</span>
                    <input 
                      type="text" 
                      inputMode="decimal"
                      value={modalAmount === '' ? '' : modalAmount} 
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === '') { setModalAmount(''); return; }
                        if (/^\d*\.?\d*$/.test(value)) {
                          const numValue = parseFloat(value);
                          if (!isNaN(numValue)) setModalAmount(numValue);
                          else setModalAmount(value);
                        }
                      }}
                      autoFocus
                      onFocus={(e) => e.target.select()}
                      className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 pl-8 pr-3 text-lg font-black focus:ring-2 focus:ring-blue-500 outline-none" />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Number of Shares</label>
                  <input type="number" value={modalShares} onChange={(e) => {
                    const v = e.target.value;
                    if (v === '') { setModalShares(''); return; }
                    const n = Number(v);
                    if (!isNaN(n) && isFinite(n) && n >= 0) setModalShares(v);
                  }}
                    step="any" placeholder="0" autoFocus
                    className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 px-3 text-lg font-black focus:ring-2 focus:ring-blue-500 outline-none" />
                </div>
              )}
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 block">Date</label>
                <input type="date" value={modalDate} onChange={(e) => setModalDate(e.target.value)}
                  className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-2.5 px-3 text-xs font-bold text-slate-600 dark:text-slate-300 focus:ring-2 focus:ring-blue-500 outline-none" />
              </div>
              <IntradayPricePicker ticker={editingTx.ticker} date={modalDate} price={modalPrice} onPriceChange={handleModalPriceChange} accentColor="blue" />
              {modalInputMode === 'shares' && editingTx.ticker !== CASH_TICKER && Number(modalShares) > 0 && modalAmount > 0 && (
                <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950 border border-blue-100 dark:border-blue-900">
                  <div className="flex justify-between items-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Total</span>
                    <span className="text-lg font-black text-blue-600 dark:text-blue-400">{formatCurrency(modalAmount)}</span>
                  </div>
                </div>
              )}
            </div>
            {editError && <p className="text-xs font-bold text-rose-500">{editError}</p>}
            <div className="flex gap-3 pt-2">
              <button onClick={closeModal} className="flex-1 py-3 rounded-2xl font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all">Cancel</button>
              <button onClick={() => saveEdit()} disabled={modalInputMode === 'shares' && editingTx.ticker !== CASH_TICKER ? !sharesModeInputValid(modalShares, modalPrice) : (!modalAmount || modalAmount <= 0)}
                className="flex-1 py-3 rounded-2xl font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 shadow-lg transition-all active:scale-95">
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Import Modal ────────────────────────────────────────────────── */}
      {modalMode === 'import' && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-lg mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2">
                <Upload className="w-4 h-4" /> Import Transactions
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 dark:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              {/* Drop zone */}
              <label
                className="flex flex-col items-center justify-center gap-1.5 py-4 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-600 hover:border-blue-300 cursor-pointer transition-colors"
                onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('border-blue-400'); }}
                onDragLeave={(e) => e.currentTarget.classList.remove('border-blue-400')}
                onDrop={(e) => {
                  e.preventDefault();
                  e.currentTarget.classList.remove('border-blue-400');
                  const file = e.dataTransfer.files?.[0];
                  if (file) handleImportFile({ target: { files: [file] } });
                }}
              >
                <Upload className="w-5 h-5 text-slate-400" />
                <span className="text-sm font-bold text-slate-500 dark:text-slate-400">Drop or choose a file</span>
                <span className="text-[10px] text-slate-400">
                  CSV / TSV · PDF · PNG · JPG
                </span>
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,.pdf,.png,.jpg,.jpeg,.webp"
                  onChange={handleImportFile}
                  className="hidden"
                />
              </label>
              <p className="text-[10px] leading-relaxed text-slate-400 dark:text-slate-500">
                Sends the uploaded statement file to OpenAI. PDF and image files are sent as base64 (images also include their file type as mimeType); pasted CSV text stays on this device.
              </p>

              {/* AI loading */}
              {importAiStatus === 'loading' && (
                <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-blue-50 dark:bg-blue-950">
                  <Loader2 className="w-4 h-4 text-blue-500 animate-spin flex-shrink-0" />
                  <span className="text-xs font-bold text-blue-600">Analyzing file with AI…</span>
                </div>
              )}

              {/* AI error */}
              {importAiStatus?.startsWith('error:') && (
                <p className="text-[10px] font-bold text-rose-500 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" /> {importAiStatus.slice(6)}
                </p>
              )}

              {/* CSV textarea — only show when no AI rows */}
              {!aiImportRows && importAiStatus !== 'loading' && (
                <>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Or paste CSV / TSV · PDF · PNG · JPG</p>
                  <textarea
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder={`Date,Asset,Name,Action,Amount\n2020-01-01,GOOGL,Alphabet Inc,buy,10000\n2023-06-15,AAPL,Apple Inc,buy,5000`}
                    rows={5}
                    className="w-full bg-slate-100 dark:bg-slate-700 border-none rounded-xl py-3 px-4 text-xs font-mono focus:ring-2 focus:ring-blue-500 outline-none resize-none"
                  />
                </>
              )}
            </div>

            {/* AI-parsed rows preview */}
            {aiImportRows?.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">{aiImportRows.length} transaction{aiImportRows.length !== 1 ? 's' : ''} found</p>
                  <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400 flex items-center gap-1">
                    <Sparkles className="w-2.5 h-2.5" /> AI
                  </span>
                <button onClick={() => { setAiImportRows(null); setImportAiStatus(null); setImportConsolidate(false); }} className="ml-auto text-[9px] text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
                    Clear
                  </button>
                </div>
                {/* Consolidate toggle — only for all-cash AI rows */}
                {aiImportRows.every(r => r.ticker === CASH_TICKER) && aiImportRows.length >= 2 && (() => {
                  const net = aiImportRows.reduce((s, r) => s + (r.type === 'deposit' ? r.amount : -r.amount), 0);
                  return (
                    <button
                      onClick={() => setImportConsolidate(v => !v)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-bold border-2 transition-colors ${
                        importConsolidate
                          ? 'border-blue-400 bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-600 text-slate-500 hover:border-blue-300'
                      }`}
                    >
                      <span>Consolidate into one transaction</span>
                      <span className={`font-black ${ net >= 0 ? 'text-indigo-600' : 'text-amber-600' }`}>
                        {net >= 0 ? '+' : ''}{formatCurrency(net)}
                      </span>
                    </button>
                  );
                })()}
                {!importConsolidate && (
                <div className="max-h-40 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                  {aiImportRows.map((row, i) => (
                    <div key={i} className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold ${
                      row.type === 'buy' ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700'
                      : row.type === 'deposit' ? 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700'
                      : row.type === 'withdraw' ? 'bg-amber-50 dark:bg-amber-950 text-amber-700'
                      : 'bg-rose-50 dark:bg-rose-950 text-rose-700'
                    }`}>
                      <span className="uppercase text-[10px] font-black w-8">{row.type}</span>
                      <span className="flex-1 truncate">{row.name} ({displayTicker(row.ticker)})</span>
                      <span>{row.isShares ? `${row.amount} shares` : formatCurrency(row.amount)}</span>
                      <span className="text-slate-400 text-[10px]">{row.date}</span>
                    </div>
                  ))}
                </div>
                )}
              </div>
            )}

            {/* CSV-parsed rows preview */}
            {!aiImportRows && importParsed.length > 0 && (
              <div className="space-y-2">
                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">{importParsed.length} transaction{importParsed.length !== 1 ? 's' : ''} found</p>
                <div className="max-h-40 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
                  {importParsed.map((row, i) => (
                    <div key={i} className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold ${
                      row.type === 'buy' ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700'
                      : row.type === 'deposit' ? 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700'
                      : row.type === 'withdraw' ? 'bg-amber-50 dark:bg-amber-950 text-amber-700'
                      : 'bg-rose-50 dark:bg-rose-950 text-rose-700'
                    }`}>
                      <span className="uppercase text-[10px] font-black w-8">{row.type}</span>
                      <span className="flex-1 truncate">{row.name} ({displayTicker(row.ticker)})</span>
                      <span>{formatCurrency(row.amount)}</span>
                      <span className="text-slate-400 text-[10px]">{row.date}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!aiImportRows && importText.trim() && importParsed.length === 0 && (
              <p className="text-[10px] font-bold text-rose-500 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> No valid transactions found. Expected: Date, Asset, Action, Amount
              </p>
            )}

            <div className="flex gap-3 pt-2">
              <button onClick={closeModal} className="flex-1 py-3 rounded-2xl font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all">Cancel</button>
              <button
                onClick={confirmImport}
                disabled={(aiImportRows ?? importParsed).length === 0}
                className="flex-1 py-3 rounded-2xl font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 shadow-lg transition-all active:scale-95"
              >
                Import {(aiImportRows ?? importParsed).length > 0 ? `(${(aiImportRows ?? importParsed).length})` : ''}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── AI Insights Modal ───────────────────────────────────────────── */}
      {modalMode === 'insights' && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={closeModal}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-lg mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2">
                <Sparkles className="w-4 h-4" /> AI Portfolio Insights
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 dark:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-[10px] leading-relaxed text-slate-400 dark:text-slate-500">
              Sends each visible asset's name, ticker, value, return and drawdown, plus net worth, stock totals, and bank balance/deposits/withdrawals to OpenAI. Hidden assets are excluded.
            </p>
            <div className="p-4 rounded-2xl bg-gradient-to-br from-blue-50 to-purple-50 dark:from-blue-950 dark:to-purple-950 border border-blue-100 dark:border-blue-900">
              {isGeneratingInsights ? (
                <div className="flex flex-col items-center justify-center py-8 gap-3">
                  <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
                  <p className="text-sm font-bold text-slate-500">Analyzing your portfolio...</p>
                </div>
              ) : (
                <div className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 space-y-4">
                  {aiInsights.split('\n\n').map((paragraph, i) => (
                    <p key={i} className="whitespace-pre-line">{paragraph}</p>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-3 pt-2">
              <button onClick={closeModal}
                className="flex-1 py-3 rounded-2xl font-bold text-white bg-blue-600 hover:bg-blue-700 shadow-lg transition-all active:scale-95">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Share Modal ────────────────────────────────────────────────────────── */}
      {shareOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[10vh] bg-black/40 backdrop-blur-sm" onClick={() => { setShareOpen(false); setShareStatus(null); setShareResult(null); }}>
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-sm mx-4 p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2">
                <Camera className="w-4 h-4" /> Share Your Portfolio
              </h3>
              <button onClick={() => { setShareOpen(false); setShareStatus(null); setShareResult(null); }} aria-label="Close share dialog" className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-[10px] leading-relaxed text-slate-400 dark:text-slate-500">
              Sharing uploads a screenshot of the selected view as a public image. Anyone with the link can view it.
            </p>
            {shareResult ? (
              <div className="space-y-3">
                {shareResult.url && (
                  <div className="flex items-center gap-2 rounded-xl bg-slate-100 dark:bg-slate-700 px-3 py-2.5 border border-slate-200 dark:border-slate-600">
                    <Link className="w-4 h-4 text-slate-400 flex-shrink-0" />
                    <input
                      readOnly
                      value={shareResult.url}
                      className="flex-1 bg-transparent text-xs font-mono text-slate-600 dark:text-slate-300 outline-none select-all truncate"
                      onFocus={(e) => e.target.select()}
                    />
                  </div>
                )}
                <div className="flex gap-2">
                  {shareResult.url && (
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(shareResult.url);
                        setShareStatus('done');
                        setTimeout(() => setShareStatus(null), 2000);
                      }}
                      className="flex-1 py-2.5 rounded-2xl font-bold text-sm text-white bg-blue-600 hover:bg-blue-700 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2"
                    >
                      {shareStatus === 'done' ? <><Check className="w-4 h-4" /> Copied!</> : <><Link className="w-4 h-4" /> Copy Link</>}
                    </button>
                  )}
                  {navigator.share && (
                    <button
                      onClick={async () => {
                        const file = new File([shareResult.blob], 'portfolio.png', { type: 'image/png' });
                        try {
                          if (navigator.canShare?.({ files: [file] })) {
                            await navigator.share({ files: [file], title: 'My Portfolio' });
                          } else if (shareResult.url) {
                            await navigator.share({ url: shareResult.url, title: 'My Portfolio' });
                          }
                        } catch { /* user cancelled */ }
                      }}
                      className={`${shareResult.url ? '' : 'flex-1 '}py-2.5 px-4 rounded-2xl font-bold text-sm text-white bg-emerald-600 hover:bg-emerald-700 shadow-lg transition-all active:scale-95 flex items-center justify-center gap-2`}
                    >
                      <Share2 className="w-4 h-4" /> Share
                    </button>
                  )}
                  {shareResult.url && (
                    <a
                      href={shareResult.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="py-2.5 px-3 rounded-2xl font-bold text-sm text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-700 hover:bg-slate-200 dark:hover:bg-slate-600 transition-all active:scale-95 flex items-center"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {[
                  { label: 'Current Chart', ref: chartRef, icon: BarChart3, desc: 'Performance & chart view' },
                  { label: 'Stats Cards', ref: statsRef, icon: DollarSign, desc: 'Portfolio value & returns' },
                  { label: 'Summary Table', ref: tableRef, icon: FileText, desc: 'Asset breakdown table' },
                ].map(({ label, ref, icon: Icon, desc }) => (
                  <button
                    key={label}
                    disabled={shareStatus === 'capturing' || !ref.current}
                    onClick={async () => {
                      setShareStatus('capturing');
                      try {
                        // Hide controls during capture
                        const hideEls = ref.current.querySelectorAll('[data-share-hide]');
                        hideEls.forEach((el) => { el.style.display = 'none'; });
                        const dataUrl = await toPng(ref.current, {
                          backgroundColor: dark ? '#0f172a' : '#ffffff',
                          pixelRatio: 2,
                        });
                        hideEls.forEach((el) => { el.style.display = ''; });
                        const res = await fetch(dataUrl);
                        const rawBlob = await res.blob();
                        const blob = await composeShareImage(rawBlob, dark);
                        let publicUrl = null;
                        // Upload to Supabase Storage for shareable link
                        if (supabase) {
                          const shareId = genId();
                          const fileName = user ? `${user.id}/${shareId}.png` : `guest/${shareId}.png`;
                          const { error } = await supabase.storage.from('screenshots').upload(fileName, blob, {
                            contentType: 'image/png',
                            cacheControl: '31536000',
                          });
                          if (!error) {
                            publicUrl = `${window.location.origin}/s/${fileName}`;
                          }
                        }
                        setShareResult({ url: publicUrl, blob });
                        setShareStatus(null);
                      } catch (err) {
                        console.error('Share capture error:', err);
                        setShareStatus('error');
                        setTimeout(() => setShareStatus(null), 2000);
                      }
                    }}
                    className="w-full flex items-center gap-4 px-4 py-3.5 rounded-2xl bg-slate-50 dark:bg-slate-700 hover:bg-slate-100 dark:hover:bg-slate-600 transition-all text-left disabled:opacity-50 border border-slate-200 dark:border-slate-600"
                  >
                    <div className="w-10 h-10 rounded-xl bg-blue-100 dark:bg-blue-900/40 flex items-center justify-center flex-shrink-0">
                      <Icon className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-sm font-bold block">{label}</span>
                      <span className="text-[11px] text-slate-400 font-medium">{desc}</span>
                    </div>
                    {shareStatus === 'capturing' && <Loader2 className="w-4 h-4 animate-spin text-blue-500 flex-shrink-0" />}
                  </button>
                ))}
              </div>
            )}
            {shareStatus === 'error' && (
              <div className="flex items-center gap-2 text-rose-500 text-xs font-bold">
                <AlertCircle className="w-4 h-4" /> Failed to capture. Try again.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Undo Toast ────────────────────────────────────────────────────────────── */}
      {deletedTx && (
        <div role="status" aria-live="polite" className="fixed bottom-8 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300 max-w-[calc(100%-2rem)]">
          <div className="bg-slate-900 dark:bg-slate-800 text-white rounded-2xl shadow-2xl px-4 py-3 flex items-center gap-3 border border-slate-700">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span className="text-sm font-bold">Transaction deleted</span>
            <button
              onClick={undoDelete}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all active:scale-95"
            >
              Undo
            </button>
          </div>
        </div>
      )}



      {/* ── E2E notices & overlays ─────────────────────────────────────── */}
      {offline && (
        <div className="fixed top-2 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200 text-[11px] font-bold shadow">
          {accountMode === 'regular' ? 'Offline — changes are not saved yet and will sync when reconnected' : 'Offline — changes are saved locally and will sync when reconnected'}
        </div>
      )}
      {uiNotice && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[70] max-w-sm w-[calc(100%-2rem)]">
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-bold shadow-2xl">
            <span className="flex-1">{uiNotice}</span>
            <button onClick={() => setUiNotice(null)} className="p-0.5 text-slate-300 hover:text-white"><X className="w-4 h-4" /></button>
          </div>
        </div>
      )}
      {overLimitState && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-40 max-w-lg w-[calc(100%-2rem)]">
          <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold shadow-xl">
            <span className="flex-1 min-w-[160px]">Vault too large to save to the cloud. Your edits stay local; reduce the vault size to sync.</span>
            <button onClick={() => setOverlayState(overLimitState)} className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px]">Details</button>
          </div>
        </div>
      )}
      {authPhase === 'guest' && guestInvalidNotice && (
        <div className="fixed inset-x-4 top-16 z-[60] mx-auto max-w-lg">
          <div className="rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950 p-4 space-y-2 text-xs text-amber-800 dark:text-amber-200 shadow-xl">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <p className="font-bold flex-1">{guestInvalidNotice.count} loaded row{guestInvalidNotice.count === 1 ? '' : 's'} could not be validated and will be kept unchanged until you edit or delete {guestInvalidNotice.count === 1 ? 'it' : 'them'}.</p>
              <button onClick={() => setGuestInvalidNotice(null)} className="p-0.5"><X className="w-4 h-4" /></button>
            </div>
            <ul className="max-h-28 overflow-auto list-disc pl-5 space-y-0.5">
              {(guestInvalidNotice.rows || []).slice(0, 20).map((r, i) => (
                <li key={i}>Row {typeof r.index === 'number' ? r.index + 1 : i + 1}{r.ticker ? ` (${r.ticker})` : ''}: {r.error || 'invalid'}</li>
              ))}
            </ul>
            <button
              onClick={() => {
                let raw = '';
                try { raw = localStorage.getItem('investo-portfolio') || ''; } catch { /* ignore */ }
                const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url; a.download = 'investo-guest-local-copy.json';
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
              className="w-full py-2 rounded-xl bg-amber-600 text-white font-bold text-xs"
            >Download local copy</button>
          </div>
        </div>
      )}

      {cacheDamagedNotice && !blockingOverlay && (
        <div className="fixed bottom-24 right-4 z-[60] max-w-xs rounded-2xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950 p-3 space-y-2 text-xs text-amber-800 dark:text-amber-200 shadow-xl">
          <p className="font-bold">The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation.</p>
          <button onClick={handleDeleteDamagedCache} className="w-full py-1.5 rounded-lg bg-rose-600 text-white font-bold text-xs">Delete damaged local backup</button>
        </div>
      )}

      {/* Leftover plaintext rows dialog */}
      {leftoverInfo && (
        <div className="fixed inset-0 z-[80] flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm overflow-y-auto px-4" role="dialog" aria-modal="true" aria-label="Leftover plaintext rows">
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-4 mb-8 max-h-[85vh] overflow-y-auto">
            {leftoverInfo.kind === 'loading' && (
              <div className="flex items-center gap-2 text-xs font-bold text-slate-400"><Loader2 className="w-4 h-4 animate-spin" /> Checking leftover plaintext data…</div>
            )}
            {leftoverInfo.kind === 'leftover' && (
              <>
                <h3 className="text-sm font-black">{leftoverInfo.N} leftover plaintext rows from an earlier migration</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">These unencrypted legacy rows are still on the server. Delete them now, or keep them for now and clean up later.</p>
                <button onClick={handleCleanupLeftover} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Delete leftover plaintext rows</button>
                <button onClick={() => setLeftoverInfo(null)} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300 text-xs font-bold">Keep for now</button>
              </>
            )}
            {(leftoverInfo.kind === 'error' || leftoverInfo.kind === 'stale-error') && (
              <>
                <h3 className="text-sm font-black">Cleanup incomplete</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{leftoverInfo.error || leftoverInfo.res?.error || 'Could not cleanup leftover plaintext data.'}</p>
                <button onClick={() => { const uid = userIdRef.current; if (uid) checkLeftovers(uid); }} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
                <button onClick={handleCleanupLeftover} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300 text-xs font-bold">Retry delete leftover plaintext rows</button>
                <button onClick={() => setLeftoverInfo(null)} className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300 text-xs font-bold">Keep for now</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Credential prompt: cached local copy download / recreate credential */}
      {renderCredModal()}

      {/* Security settings */}
      {securityOpen && user && authPhase === 'unlocked' && (
        <div className="fixed inset-0 z-[75] flex items-start justify-center pt-[8vh] bg-black/50 backdrop-blur-sm overflow-y-auto" onClick={() => setSecurityOpen(false)} role="dialog" aria-modal="true" aria-label="Security settings">
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-lg mx-4 p-6 space-y-4 mb-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-widest text-blue-600 flex items-center gap-2"><ShieldCheck className="w-4 h-4" /> Security</h3>
              <button onClick={() => setSecurityOpen(false)} aria-label="Close security settings" className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1"><X className="w-5 h-5" /></button>
            </div>
            {accountMode === 'regular' ? (
              <div className="space-y-4">
                <div className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 rounded-xl p-3">
                  Regular account: portfolio data is stored on the server without end-to-end encryption and syncs automatically. API keys can read your portfolio through the API. No passphrase is required.
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">API keys</p>
                    {apiKeysBusy && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
                  </div>
                  {revealedKey && (
                    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl p-2.5 space-y-1.5">
                      <p className="text-[10px] font-bold text-amber-700 dark:text-amber-400">Copy this key — it won't be shown again.</p>
                      <div className="flex gap-1">
                        <code className="flex-1 text-[10px] bg-white dark:bg-slate-800 rounded-lg px-2 py-1.5 font-mono text-slate-700 dark:text-slate-300 break-all select-all">{revealedKey}</code>
                        <button
                          type="button"
                          onClick={copyRevealedKey}
                          className="p-1.5 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 flex-shrink-0"
                          title="Copy"
                        >
                          {keyCopied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  )}
                  {apiKeys.length === 0 && !apiKeysBusy && (
                    <p className="text-[11px] text-slate-400">No API keys yet.</p>
                  )}
                  {apiKeys.map((k) => (
                    <div key={k.id} className="flex items-center gap-2 px-2.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-700/50">
                      <div className="flex-1 min-w-0">
                        <p className="text-[11px] font-bold text-slate-600 dark:text-slate-300 truncate">{k.name}</p>
                        <p className="text-[10px] text-slate-400 flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5" />
                          {k.last_used_at ? `Used ${new Date(k.last_used_at).toLocaleDateString()}` : 'Never used'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteApiKey(k.id)}
                        disabled={apiKeysBusy}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-900/20 disabled:opacity-40"
                        title="Delete key"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <form className="flex gap-1.5" onSubmit={handleCreateApiKey}>
                    <input
                      value={newKeyName}
                      onChange={(e) => setNewKeyName(e.target.value)}
                      placeholder="Key name…"
                      disabled={apiKeysBusy}
                      className="flex-1 bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 placeholder:text-slate-400 outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                    />
                    <button
                      type="submit"
                      disabled={apiKeysBusy}
                      className="px-3 py-2 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-xs font-bold disabled:opacity-50"
                    >Generate</button>
                  </form>
                  {apiKeysError && <p role="alert" className="text-xs font-bold text-rose-500">{apiKeysError}</p>}
                </div>
                {settingsError && <p role="alert" className="text-xs font-bold text-rose-500">{settingsError}</p>}
                {settingsMsg && <p role="status" className="text-xs font-bold text-emerald-600">{settingsMsg}</p>}
                <p className="text-[11px] text-slate-400">The JSON backup is an unencrypted file containing your full vault — store it somewhere private.</p>
                <div className="flex flex-col sm:flex-row gap-2 border-t border-slate-100 dark:border-slate-700 pt-3">
                  <button
                    onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }}
                    disabled={!vaultRef.current}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-40"
                  >Download backup (JSON)</button>
                  <button
                    onClick={handleStartSecretMigration}
                    disabled={settingsBusy || apiKeysBusy}
                    className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
                  >{settingsBusy ? 'Preparing migration…' : 'Migrate to secret'}</button>
                </div>
              </div>
            ) : (
            <>
            <div className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 rounded-xl p-3">
              Note: this does not rotate the DEK, revoke other unlocked devices, or invalidate previously cached local copies on other devices. There is no DEK rotation and no device revocation. A leaked DEK is not fixed by a passphrase change. Old passphrases may still unlock offline copies already cached on other devices until they reconnect and refresh vault keys. Deleting your Google account and signing up again with the same email creates a new account (a new user id), and the old vault and passphrase cannot be recovered.
            </div>
            {!settingsRecoveryDraft ? (
              <div className="space-y-3">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Current credential</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="password"
                    autoComplete="current-password"
                    aria-label="Current passphrase"
                    disabled={settingsBusy}
                    value={settingsCurrentPass}
                    onChange={(e) => { setSettingsCurrentPass(e.target.value); setSettingsError(null); }}
                    placeholder="Current passphrase"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-xs outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                  />
                  <input
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="Or current recovery code"
                    disabled={settingsBusy}
                    value={settingsCurrentRecovery}
                    onChange={(e) => { setSettingsCurrentRecovery(e.target.value); setSettingsError(null); }}
                    placeholder="Or current recovery code"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-xs font-mono outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                  />
                </div>
                <div className="border-t border-slate-100 dark:border-slate-700 pt-3 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Change passphrase (keeps your recovery code)</p>
                  <input
                    type="password"
                    autoComplete="new-password"
                    aria-label="New passphrase"
                    disabled={settingsBusy}
                    value={settingsNewPass}
                    onChange={(e) => { setSettingsNewPass(e.target.value); setSettingsError(null); }}
                    placeholder="New passphrase (12+ characters)"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-xs outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    aria-label="Confirm new passphrase"
                    disabled={settingsBusy}
                    value={settingsNewConfirm}
                    onChange={(e) => { setSettingsNewConfirm(e.target.value); setSettingsError(null); }}
                    placeholder="Confirm new passphrase"
                    className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-xs outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                  />
                  <p className="text-[11px] text-slate-400">At least 12 characters (up to 1024); leading and trailing spaces count — the passphrase is not trimmed. Your recovery code stays valid.</p>
                  <button
                    disabled={settingsBusy}
                    onClick={handleChangePassphrase}
                    className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold disabled:opacity-50"
                  >Change passphrase</button>
                </div>
                <div className="border-t border-slate-100 dark:border-slate-700 pt-3 space-y-2">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Recovery code</p>
                  <button
                    disabled={settingsBusy}
                    onClick={handleGenerateNewRecovery}
                    className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-50"
                  >Regenerate recovery code</button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs font-bold text-slate-600 dark:text-slate-300">Save this new recovery code. It is shown only once. The old recovery code will stop working after confirmation.</p>
                <code aria-label="New recovery code" className="block text-center text-base sm:text-lg leading-relaxed font-black tracking-widest bg-slate-100 dark:bg-slate-700 rounded-xl p-3 select-all break-all">
                  {settingsRecoveryDraft.match(/.{1,4}/g)?.join(' ')}
                </code>
                <input
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label="Re-enter new recovery code"
                  autoFocus
                  disabled={settingsBusy}
                  value={settingsRecoveryReentry}
                  onChange={(e) => { setSettingsRecoveryReentry(e.target.value); setSettingsError(null); }}
                  placeholder="Re-enter new recovery code"
                  className="w-full bg-slate-100 dark:bg-slate-700 rounded-xl px-3 py-2.5 text-xs font-mono outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                />
                <button
                  disabled={settingsBusy}
                  onClick={handleSaveNewRecovery}
                  className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold disabled:opacity-50"
                >Save new recovery code</button>
                <button
                  onClick={() => { setSettingsRecoveryDraft(null); setSettingsRecoveryReentry(''); setSettingsError(null); }}
                  className="w-full py-2 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-500 text-xs font-bold"
                >Cancel</button>
              </div>
            )}
            {settingsError && <p role="alert" className="text-xs font-bold text-rose-500">{settingsError}</p>}
            {settingsMsg && <p role="status" className="text-xs font-bold text-emerald-600">{settingsMsg}</p>}
            <p className="text-[11px] text-slate-400">The JSON backup is an unencrypted file containing your full vault — store it somewhere private.</p>
            <div className="flex flex-col sm:flex-row gap-2 border-t border-slate-100 dark:border-slate-700 pt-3">
              <button
                onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }}
                disabled={!vaultRef.current}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold disabled:opacity-40"
              >Download backup (JSON)</button>
              <button
                onClick={() => { setSecurityOpen(false); lockVault(); }}
                className="flex-1 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900 text-xs font-bold"
              >Lock</button>
            </div>
            <div className="border-t border-slate-100 dark:border-slate-700 pt-3 space-y-2">
              <p className="text-[11px] text-slate-400">Migrating to a regular account decrypts your portfolio on this device and stores it on the server without end-to-end encryption. Your passphrase and recovery code will stop protecting it.</p>
              <button
                onClick={handleStartRegularMigration}
                disabled={settingsBusy}
                className="w-full py-2.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 text-xs font-bold disabled:opacity-50"
              >Migrate to regular account</button>
            </div>
            </>
            )}
          </div>
        </div>
      )}

      {/* Blocking sync / auth overlay modals (terminal is a non-blocking persistent banner) */}
      {blockingOverlay && blockingOverlay.type !== 'over-limit' && blockingOverlay.type !== 'terminal' && (
        <div className="fixed inset-0 z-[90] flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm overflow-y-auto px-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-3 mb-8 max-h-[85vh] overflow-y-auto">
            {blockingOverlay.type === 'conflict' && (
              <>
                <h3 className="text-sm font-black">Sync conflict</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Another device changed the cloud copy. Download a backup before choosing how to resolve this conflict.</p>
                {blockingOverlay.error && <p className="text-xs font-bold text-rose-500">{blockingOverlay.error}</p>}
                <button onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>
                <button onClick={handleOverwriteServer} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Overwrite server with this device's copy</button>
                <button onClick={handleReloadLatest} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Reload latest (discard unsaved changes)</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'missing' && (
              <>
                <h3 className="text-sm font-black">{blockingOverlay.noCache ? 'Vault data is missing' : 'Cloud copy is missing. Recreate it from this device?'}</h3>
                {!blockingOverlay.noCache && (
                  <>
                    <p className="text-xs text-slate-500 dark:text-slate-400">The encrypted cloud vault was deleted or is missing. You can recreate it from this device's copy.</p>
                    {blockingOverlay.error && <p className="text-xs font-bold text-rose-500">{blockingOverlay.error}</p>}
                    <button onClick={handleMissingRecreate} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Recreate from this device</button>
                    {vaultRef.current && <button onClick={() => exportVaultBackup(vaultRef.current)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>}
                  </>
                )}
                {blockingOverlay.noCache && <p className="text-xs text-slate-500 dark:text-slate-400">No local encrypted cache exists on this device to recreate the cloud vault.</p>}
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'rollback' && (
              <>
                <h3 className="text-sm font-black">Server copy is older than this device's last saved version</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">The server copy is at an older version than this device's saved base.</p>
                {blockingOverlay.error && <p className="text-xs font-bold text-rose-500">{blockingOverlay.error}</p>}
                <button onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>
                <button onClick={handleRollbackUseServer} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-sm font-bold">Use server (older)</button>
                <button onClick={handleRollbackRestore} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Restore this device's copy (overwrite server)</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'rekeyed' && (
              <>
                <h3 className="text-sm font-black">This account's vault was reset or re-keyed on another device</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">This device's key can no longer decrypt the cloud vault. Download a backup from this device before locking or signing out.</p>
                {blockingOverlay.error && <p className="text-xs font-bold text-rose-500">{blockingOverlay.error}</p>}
                {vaultRef.current && <button onClick={() => exportVaultBackup(vaultRef.current)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>}
                <button onClick={handleReloadLatest} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Reload latest</button>
                <button onClick={() => { setOverlayState(null); lockVault(); }} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Lock</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'missing-keys' && (
              <>
                <h3 className="text-sm font-black">Vault unavailable</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">This vault is missing its key row. Reset the vault to start over.</p>
                {cacheStatusRef.current === 'ok' && <button onClick={() => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null })} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
                {cacheStatusRef.current === 'damaged' && <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>}
                {bootState?.hasLegacyPortfolios && <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Roll back encryption setup and migrate legacy data</button>}
                <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'cache-mismatch' && (
              <>
                <h3 className="text-sm font-black">Local copy could not be verified</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{blockingOverlay.stage === 'multi-tab' ? 'Another tab changed the local copy and it could not be decrypted or validated here. Download it with its credentials or reload the latest server copy.' : 'The cached local copy on this device does not match the current vault. You can download it with its credentials or discard it and load the server copy.'}</p>
                {blockingOverlay.error && <p className="text-xs font-bold text-rose-500">{blockingOverlay.error}</p>}
                <button onClick={() => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null, stage: blockingOverlay.stage === 'multi-tab' ? undefined : 'cache-mismatch', downloaded: false })} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>
                {blockingOverlay.stage !== 'multi-tab' && (
                  <button onClick={handleCacheDiscardContinue} className="w-full py-2.5 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-sm font-bold border border-rose-200 dark:border-rose-800">Discard local copy and continue with server copy</button>
                )}
                <button onClick={handleReloadLatest} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Reload latest</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'cache-damaged' && (
              <>
                <h3 className="text-sm font-black">Damaged local backup</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">The local encrypted backup on this device is damaged. It will not be overwritten or deleted without your confirmation.</p>
                <button onClick={handleDeleteDamagedCache} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Delete damaged local backup</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'vault-unavailable' && (
              <>
                <h3 className="text-sm font-black">Vault unavailable</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{blockingOverlay.error || blockingOverlay.message || 'Vault key data is missing or unsupported.'}</p>
                {cacheStatusRef.current === 'ok' && <button onClick={() => setCredModal({ mode: 'download', credType: 'passphrase', cred: '', error: null })} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download local copy</button>}
                {cacheStatusRef.current === 'damaged' && <button onClick={handleDeleteDamagedCache} className="w-full py-2 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-600 text-xs font-bold">Delete damaged local backup</button>}
                {bootState?.hasLegacyPortfolios && <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Roll back encryption setup and migrate legacy data</button>}
                <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'format-corrupted' && (
              <>
                <h3 className="text-sm font-black">Vault format not supported / corrupted</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{blockingOverlay.message || blockingOverlay.error || 'The stored vault could not be validated.'}</p>
                {blockingOverlay.reloadable && <button onClick={handleReloadLatest} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Reload latest</button>}
                {vaultRef.current && <button onClick={() => exportVaultBackup(vaultRef.current)} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>}
                {bootState?.hasLegacyPortfolios && <button onClick={handleRollbackToMigration} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Roll back encryption setup and migrate legacy data</button>}
                <button onClick={handleResetVault} className="w-full py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold">Reset vault</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'unreachable' && (
              <>
                <h3 className="text-sm font-black">Could not reach sync service</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Check your connection and try again.</p>
                <button onClick={handleTerminalRetry} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
            {blockingOverlay.type === 'error' && (
              <>
                <h3 className="text-sm font-black">Sync error</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{blockingOverlay.error || blockingOverlay.message || 'Something went wrong while saving.'}</p>
                <button onClick={handleTerminalRetry} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Retry</button>
                <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Over-limit modal */}
      {blockingOverlay && blockingOverlay.type === 'over-limit' && (
        <div className="fixed inset-0 z-[90] flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm overflow-y-auto px-4" role="dialog" aria-modal="true">
          <div className="bg-white dark:bg-slate-800 rounded-[2rem] shadow-2xl w-full max-w-md mx-4 p-6 space-y-3 mb-8 max-h-[85vh] overflow-y-auto">
            <h3 className="text-sm font-black">Vault too large</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {blockingOverlay.stage === 'plaintext'
                ? 'This vault is too large to encrypt (over 5,000,000 bytes of plaintext). Your edits remain local. Download a backup and reduce the vault size to save.'
                : 'The encrypted vault is too large to save to the cloud (over 400,000 characters). Your edits remain local. Reduce the vault size to save.'}
            </p>
            <button onClick={() => { if (vaultRef.current) exportVaultBackup(vaultRef.current); }} className="w-full py-2.5 rounded-xl bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold">Download backup</button>
            <button onClick={handleOverLimitClose} className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold">Open local vault to reduce size</button>
            <button onClick={signOut} disabled={isSigningOut} className="w-full py-2 rounded-xl text-slate-500 text-xs font-bold">Sign out</button>
          </div>
        </div>
      )}

      <style>{`.custom-scrollbar::-webkit-scrollbar { width: 4px; } .custom-scrollbar::-webkit-scrollbar-track { background: transparent; } .custom-scrollbar::-webkit-scrollbar-thumb { background: #e2e8f0; border-radius: 10px; }`}</style>
      <Analytics />
    </div>
  );
};

export default App;
