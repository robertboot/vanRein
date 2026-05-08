import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { GiCow, GiPig, GiSheep, GiChicken, GiSalmon } from "react-icons/gi";
import { QRCodeSVG } from "qrcode.react";
import QrScanner from "qr-scanner";
import { supabase } from "./lib/supabase";

// DB row <-> app shape mappers
const brandFromRow = (row) => ({
  businessName: row.business_name,
  tagline: row.tagline,
  estYear: row.est_year,
  logo: row.logo || null,
  customCuts: row.custom_cuts || {},
  customProteins: Array.isArray(row.custom_proteins) ? row.custom_proteins : [],
  shelfLifeOverrides: row.shelf_life_overrides || {},
});
const brandToRow = (b) => ({
  business_name: b.businessName,
  tagline: b.tagline,
  est_year: b.estYear,
  logo: b.logo || null,
  custom_cuts: b.customCuts || {},
  custom_proteins: b.customProteins || [],
  shelf_life_overrides: b.shelfLifeOverrides || {},
});
const itemFromRow = (row) => ({
  id: row.id,
  meat: row.meat,
  meatKey: row.meat_key,
  cut: row.cut,
  packed: row.packed,
  useBy: row.use_by,
  weight: row.weight || "",
  units: row.units || "",
  lot: row.lot,
  checked: row.checked,
  addedAt: row.added_at,
});

// Encode item data as URL with a hash payload for QR scanning.
const buildScanUrl = (data) => {
  try {
    const json = JSON.stringify(data);
    const b64 = btoa(unescape(encodeURIComponent(json)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}#scan=${b64}`;
  } catch {
    return "";
  }
};

const decodeScanPayload = (encoded) => {
  try {
    const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "===".slice(0, (4 - (b64.length % 4)) % 4);
    const json = decodeURIComponent(escape(atob(padded)));
    return JSON.parse(json);
  } catch {
    return null;
  }
};

const DEFAULT_BRAND = {
  businessName: "VAN REIN FARMS",
  tagline: "KEEP FROZEN",
  estYear: "2017",
  accentColor: "",
  logo: null,
  customCuts: {},
  customProteins: [], // [{ key, label, code, shelfLifeDays }]
  shelfLifeOverrides: {}, // { BEEF: 12, FISH: 6, ... } — months overrides for built-in proteins
};

const fmtDate = (d) => {
  if (!d) return "";
  const dt = typeof d === "string" ? new Date(d + "T00:00:00") : d;
  const months = ["JAN","FEB","MAR","APR","MAY","JUN","JUL","AUG","SEP","OCT","NOV","DEC"];
  return `${String(dt.getDate()).padStart(2, "0")} ${months[dt.getMonth()]} ${dt.getFullYear()}`;
};

const addDays = (dateStr, days) => {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const resizeImage = (file, maxDim) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(maxDim / img.width, maxDim / img.height, 1);
        const w = Math.round(img.width * ratio);
        const h = Math.round(img.height * ratio);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/png"));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

// Built-in cuts for a protein key (empty for custom proteins).
const builtinCuts = (meatKey) => MEATS[meatKey]?.cuts || [];

// Normalize stored cut config. New shape uses an `on` whitelist (default behavior:
// nothing enabled). Legacy array / `off` formats are migrated on read.
const normalizeCutsConfig = (meatKey, raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const custom = raw.custom || [];
    const waterMap = raw.waterMap || {};
    if (Array.isArray(raw.on)) {
      return { on: raw.on, custom, waterMap };
    }
    if (Array.isArray(raw.off)) {
      // Migrate old "off" blacklist → "on" whitelist (preserves prior selection).
      const all = [...builtinCuts(meatKey), ...custom];
      const on = all.filter((c) => !raw.off.includes(c));
      return { on, custom, waterMap };
    }
    return { on: [], custom, waterMap };
  }
  if (Array.isArray(raw)) {
    const defaults = builtinCuts(meatKey);
    const custom = raw.filter((c) => !defaults.includes(c));
    return { on: raw, custom, waterMap: {} };
  }
  return { on: [], custom: [], waterMap: {} };
};

const allKnownCuts = (meatKey, customCuts) => {
  const norm = normalizeCutsConfig(meatKey, customCuts?.[meatKey]);
  return [...new Set([...builtinCuts(meatKey), ...norm.custom])].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
};

const getCutsFor = (meatKey, customCuts) => {
  const norm = normalizeCutsConfig(meatKey, customCuts?.[meatKey]);
  return [...norm.on].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
};

const isCutEnabled = (meatKey, cut, customCuts) => {
  const norm = normalizeCutsConfig(meatKey, customCuts?.[meatKey]);
  return norm.on.includes(cut);
};

const isCutCustom = (meatKey, cut, customCuts) => {
  const norm = normalizeCutsConfig(meatKey, customCuts?.[meatKey]);
  return norm.custom.includes(cut);
};

const cutTerm = (meatKey, plural = false) =>
  meatKey === "FISH" ? "SPECIES" : (plural ? "CUTS" : "CUT");

const FISH_SALTWATER = [
  "Amberjack", "Barracuda",
  "Bass, Striped",
  "Bluefish",
  "Clam, Razor", "Cobia",
  "Cod, Atlantic", "Cod, Pacific",
  "Crab, Blue", "Crab, Dungeness", "Crab, King", "Crab, Snow", "Crab, Stone",
  "Drum, Black", "Drum, Red (Redfish)",
  "Flounder, Summer (Fluke)", "Flounder, Winter",
  "Geoduck",
  "Grouper, Black", "Grouper, Gag", "Grouper, Red", "Grouper, Scamp", "Grouper, Yellowedge",
  "Haddock",
  "Halibut, Atlantic", "Halibut, Pacific",
  "Jack, Almaco",
  "Lingcod",
  "Lobster, Maine", "Lobster, Spiny",
  "Mackerel, Atlantic", "Mackerel, King", "Mackerel, Pacific", "Mackerel, Spanish",
  "Mahi-Mahi", "Mussels", "Octopus", "Oysters",
  "Permit",
  "Pollock", "Pompano", "Porgy", "Quahog",
  "Rockfish",
  "Sablefish", "Sailfish",
  "Salmon, Atlantic", "Salmon, Chinook (King)", "Salmon, Chum",
  "Salmon, Coho (Silver)", "Salmon, Pink", "Salmon, Sockeye",
  "Scallops, Bay", "Scallops, Sea",
  "Sea Bass, Black", "Sea Bass, White",
  "Seatrout, Speckled",
  "Shark, Mako", "Sheepshead",
  "Shrimp, Brown", "Shrimp, Pink", "Shrimp, Royal Red", "Shrimp, White",
  "Smelt, Rainbow",
  "Snapper, Lane", "Snapper, Mangrove", "Snapper, Mutton",
  "Snapper, Red", "Snapper, Vermilion", "Snapper, Yellowtail",
  "Sole, Dover", "Sole, Petrale",
  "Spot", "Squid", "Swordfish",
  "Tautog (Blackfish)", "Tilefish", "Triggerfish", "Tripletail",
  "Tuna, Albacore", "Tuna, Blackfin", "Tuna, Bluefin", "Tuna, Skipjack", "Tuna, Yellowfin",
  "Wahoo", "Weakfish",
  "Yellowtail, California",
];

const FISH_FRESHWATER = [
  "Bass, Largemouth", "Bass, Smallmouth", "Bass, White",
  "Bluegill", "Bowfin", "Buffalo Fish", "Burbot", "Carp",
  "Catfish, Blue", "Catfish, Bullhead", "Catfish, Channel", "Catfish, Flathead",
  "Cisco",
  "Crappie, Black", "Crappie, White", "Crayfish",
  "Drum, Freshwater",
  "Muskellunge",
  "Paddlefish", "Perch, Yellow",
  "Pickerel, Chain", "Pike, Northern",
  "Pumpkinseed", "Rock Bass",
  "Salmon, Kokanee",
  "Sauger", "Shad, American",
  "Steelhead", "Sturgeon", "Sucker",
  "Trout, Brook", "Trout, Brown", "Trout, Cutthroat", "Trout, Lake", "Trout, Rainbow",
  "Walleye",
  "Whitefish, Lake",
];

const FISH_WATER_OF = (() => {
  const m = {};
  FISH_SALTWATER.forEach((n) => (m[n] = "saltwater"));
  FISH_FRESHWATER.forEach((n) => (m[n] = "freshwater"));
  return m;
})();

const fishCategoryOf = (name) => FISH_WATER_OF[name] || "custom";

const MEATS = {
  BEEF: {
    label: "Beef",
    color: "#8B1F1F",
    cuts: [
      "Back Ribs", "Bottom Round Roast", "Brisket", "Chuck Roast", "Chuck Steak",
      "Cube Steak", "Diced Beef", "Eye of Round Roast", "Filet Mignon", "Flank Steak",
      "Flat Iron", "Ground Beef", "Hanger Steak", "Heart", "Kebab Meat",
      "Liver", "Marrow Bones", "Minute Steak", "Oxtail",
      "Porterhouse", "Prime Rib", "Rib Roast", "Ribeye", "Round Steak",
      "Rump Roast", "Shank", "Short Ribs", "Sirloin Roast", "Sirloin Steak",
      "Skirt Steak", "Soup Bones", "Stew Meat", "Stir Fry Strips", "Strip Steak",
      "T-Bone", "Tenderloin", "Tenderloin Roast", "Tongue", "Top Round Roast",
      "Top Sirloin", "Tri-Tip",
    ],
    shelfLifeDays: 365,
    code: "BF",
  },
  PORK: {
    label: "Pork",
    color: "#C77B8A",
    cuts: [
      "Baby Back Ribs", "Bacon", "Belly Slices", "Boston Butt", "Breakfast Sausage",
      "Carnitas", "Country-Style Ribs", "Cutlet", "Diced Pork", "Ground Pork",
      "Ham", "Ham Roast", "Heart", "Hock", "Italian Sausage",
      "Jowl", "Kebab Meat", "Leg Roast", "Liver", "Loin Chop",
      "Picnic Shoulder", "Pork Belly", "Pork Chop", "Pork Loin Roast",
      "Pork Sausage", "Pork Shoulder Roast", "Pork Steak", "Rib Chop", "Rib Tips",
      "Shank", "Shoulder Chop", "Soup Bones", "Spare Ribs", "St. Louis Ribs",
      "Stew Meat", "Tenderloin",
    ],
    shelfLifeDays: 365,
    code: "PK",
  },
  LAMB: {
    label: "Lamb",
    color: "#5B3A29",
    cuts: [
      "Boneless Leg", "Breast", "Cutlet", "Denver Ribs", "Diced Lamb",
      "Foreshank", "Ground Lamb", "Heart", "Hindshank", "Kebab Meat",
      "Kidney", "Lamb Chop", "Lamb Mince", "Lamb Ribs", "Leg of Lamb",
      "Leg Steak", "Liver", "Loin Chop", "Loin Roast", "Neck",
      "Rack of Lamb", "Rib Chop", "Rump Roast", "Saddle",
      "Shank", "Shoulder Chop", "Shoulder Roast", "Sirloin Chop", "Soup Bones",
      "Stew Meat",
    ],
    shelfLifeDays: 365,
    code: "LB",
  },
  CHICKEN: {
    label: "Chicken",
    color: "#B8860B",
    cuts: [
      "Backs", "Bone-In Breast", "Bone-In Thighs", "Boneless Skinless Breast",
      "Boneless Skinless Thighs", "Bones", "Breast Fillet", "Chicken Breast",
      "Chicken Cubes", "Chicken Cutlet", "Chicken Legs", "Chicken Mince",
      "Chicken Tenders", "Chicken Thighs", "Chicken Wings", "Diced Chicken",
      "Drumettes", "Drumsticks", "Feet", "Giblets",
      "Ground Chicken", "Half Chicken", "Heart", "Kebab Meat", "Leg Quarter",
      "Liver", "Necks", "Party Wings", "Quarter Chicken",
      "Schnitzel", "Stir Fry Strips", "Tenderloins", "Whole Chicken", "Whole Wings",
      "Wingettes",
    ],
    shelfLifeDays: 365,
    code: "CK",
  },
  FISH: {
    label: "Fish",
    color: "#1F5F6B",
    cuts: [
      "Amberjack", "Barracuda",
      "Bass, Largemouth", "Bass, Smallmouth", "Bass, Striped", "Bass, White",
      "Bluefish", "Bluegill", "Bowfin", "Buffalo Fish", "Burbot", "Carp",
      "Catfish, Blue", "Catfish, Bullhead", "Catfish, Channel", "Catfish, Flathead",
      "Cisco", "Clam, Razor", "Cobia",
      "Cod, Atlantic", "Cod, Pacific",
      "Crab, Blue", "Crab, Dungeness", "Crab, King", "Crab, Snow", "Crab, Stone",
      "Crappie, Black", "Crappie, White", "Crayfish",
      "Drum, Black", "Drum, Freshwater", "Drum, Red (Redfish)",
      "Flounder, Summer (Fluke)", "Flounder, Winter",
      "Geoduck",
      "Grouper, Black", "Grouper, Gag", "Grouper, Red", "Grouper, Scamp", "Grouper, Yellowedge",
      "Haddock",
      "Halibut, Atlantic", "Halibut, Pacific",
      "Jack, Almaco",
      "Lingcod",
      "Lobster, Maine", "Lobster, Spiny",
      "Mackerel, Atlantic", "Mackerel, King", "Mackerel, Pacific", "Mackerel, Spanish",
      "Mahi-Mahi", "Muskellunge", "Mussels", "Octopus", "Oysters",
      "Paddlefish", "Perch, Yellow", "Permit",
      "Pickerel, Chain", "Pike, Northern",
      "Pollock", "Pompano", "Porgy", "Pumpkinseed", "Quahog",
      "Rock Bass", "Rockfish",
      "Sablefish", "Sailfish",
      "Salmon, Atlantic", "Salmon, Chinook (King)", "Salmon, Chum",
      "Salmon, Coho (Silver)", "Salmon, Kokanee", "Salmon, Pink", "Salmon, Sockeye",
      "Sauger",
      "Scallops, Bay", "Scallops, Sea",
      "Sea Bass, Black", "Sea Bass, White",
      "Seatrout, Speckled",
      "Shad, American",
      "Shark, Mako", "Sheepshead",
      "Shrimp, Brown", "Shrimp, Pink", "Shrimp, Royal Red", "Shrimp, White",
      "Smelt, Rainbow",
      "Snapper, Lane", "Snapper, Mangrove", "Snapper, Mutton",
      "Snapper, Red", "Snapper, Vermilion", "Snapper, Yellowtail",
      "Sole, Dover", "Sole, Petrale",
      "Spot", "Squid", "Steelhead", "Sturgeon", "Sucker", "Swordfish",
      "Tautog (Blackfish)", "Tilefish", "Triggerfish", "Tripletail",
      "Trout, Brook", "Trout, Brown", "Trout, Cutthroat", "Trout, Lake", "Trout, Rainbow",
      "Tuna, Albacore", "Tuna, Blackfin", "Tuna, Bluefin", "Tuna, Skipjack", "Tuna, Yellowfin",
      "Wahoo", "Walleye", "Weakfish",
      "Whitefish, Lake",
      "Yellowtail, California",
    ],
    shelfLifeDays: 180,
    code: "FH",
  },
};

const SIZES = {
  full: { name: "4 × 6 in", desc: "Standard", w: 440, h: 660, classes: "aspect-[4/6]" },
  compact: { name: "2 × 4 in", desc: "Strip", w: 320, h: 640, classes: "aspect-[2/4]" },
};

const PRINTERS = [
  {
    name: "Zebra ZD421d",
    badge: "Commercial",
    badgeColor: "#8B1F1F",
    price: "$350–500",
    bestFor: "Butcher shops, freezer storage, long shelf life",
    pros: "Thermal transfer option for freezer-safe labels that won't fade. Industrial reliability, 8+ hr daily use.",
    cons: "Higher upfront cost, needs ribbon for thermal transfer mode.",
    method: "Thermal transfer (recommended for freezer)",
  },
  {
    name: "Rollo X1040",
    badge: "Best Overall",
    badgeColor: "#1a1816",
    price: "$180–230",
    bestFor: "Small farms, farmers markets, fridge/short-term freezer",
    pros: "Plug-and-play USB, ~1 label/sec, 4×6 native, works with any OS print dialog.",
    cons: "Direct thermal only — labels fade after ~6 weeks in deep freeze.",
    method: "Direct thermal",
  },
  {
    name: "MUNBYN RW403B",
    badge: "Wireless",
    badgeColor: "#B8860B",
    price: "$80–130",
    bestFor: "Home butchers, hunters, occasional use, phone-first workflow",
    pros: "Bluetooth + USB, prints from phone, great value, app has food-specific design elements.",
    cons: "Direct thermal only. Stick to MUNBYN-brand label rolls for best results.",
    method: "Direct thermal",
  },
  {
    name: "Brother QL-820NWB",
    badge: "Networked",
    badgeColor: "#5B3A29",
    price: "$200–280",
    bestFor: "Multi-user kitchens, networked workflows, custom label sizes",
    pros: "WiFi + Ethernet + Bluetooth + USB. Black/red two-color labels available. P-touch software.",
    cons: "Uses proprietary DK label cassettes (locked to ~62mm width).",
    method: "Direct thermal",
  },
];


const todayISO = () => new Date().toISOString().slice(0, 10);


function AutoFitText({ text, maxSize, minSize = 12, className = "", style = {} }) {
  const containerRef = useRef(null);
  const [fontSize, setFontSize] = useState(maxSize);

  useLayoutEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;

    const fit = () => {
      const containerWidth = container.clientWidth;
      if (containerWidth === 0) return;

      const cs = window.getComputedStyle(container);
      const measure = document.createElement("span");
      measure.style.cssText = `
        position: fixed; top: -9999px; left: -9999px;
        visibility: hidden; white-space: nowrap;
        font-family: ${cs.fontFamily};
        font-weight: ${cs.fontWeight};
        font-style: ${cs.fontStyle};
        letter-spacing: ${cs.letterSpacing};
      `;
      measure.textContent = text;
      document.body.appendChild(measure);

      let size = maxSize;
      measure.style.fontSize = `${size}px`;
      while (measure.offsetWidth > containerWidth && size > minSize) {
        size -= 1;
        measure.style.fontSize = `${size}px`;
      }
      document.body.removeChild(measure);
      setFontSize(size);
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    return () => observer.disconnect();
  }, [text, maxSize, minSize]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ ...style, fontSize: `${fontSize}px`, whiteSpace: "nowrap", overflow: "hidden" }}
    >
      {text}
    </div>
  );
}

function ProteinSilhouette({ kind, height = 80 }) {
  const props = {
    size: height,
    color: "#1a1816",
    style: { display: "block" },
    "aria-hidden": true,
  };
  switch (kind) {
    case "BEEF":
      return <GiCow {...props} />;
    case "PORK":
      return <GiPig {...props} />;
    case "LAMB":
      return <GiSheep {...props} />;
    case "CHICKEN":
      return <GiChicken {...props} />;
    case "FISH":
      return <GiSalmon {...props} />;
    default:
      return null;
  }
}

function ScannerModal({ onClose, onScan, scanResult, inventory, matchScanToInventory, onCheckOut, onClearResult }) {
  const videoRef = useRef(null);
  const scannerRef = useRef(null);
  const [error, setError] = useState("");
  const [hasCamera, setHasCamera] = useState(true);

  useEffect(() => {
    if (scanResult) return; // Pause scanning when a result is on screen

    let canceled = false;
    let scanner;

    QrScanner.hasCamera()
      .then((has) => {
        if (canceled) return;
        if (!has) {
          setHasCamera(false);
          setError("No camera detected on this device.");
          return;
        }
        if (!videoRef.current) return;
        scanner = new QrScanner(
          videoRef.current,
          (result) => onScan(result.data),
          { returnDetailedScanResult: true, highlightScanRegion: true, highlightCodeOutline: true }
        );
        scannerRef.current = scanner;
        return scanner.start();
      })
      .catch((err) => {
        if (!canceled) setError(err?.message || "Could not access camera.");
      });

    return () => {
      canceled = true;
      if (scanner) {
        scanner.stop();
        scanner.destroy();
      }
    };
  }, [scanResult, onScan]);

  const matched = scanResult?.payload ? matchScanToInventory(scanResult.payload, inventory) : null;

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8"
      style={{ background: "rgba(0,0,0,0.9)" }}
      onClick={onClose}
    >
      <div
        className="bg-stone-950 border border-stone-700 max-w-lg w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-stone-800 px-5 py-4 flex items-center justify-between">
          <div>
            <div className="font-mono text-[10px] tracking-[0.3em] text-stone-500">INVENTORY</div>
            <h2 className="font-display text-xl text-stone-100 mt-0.5">Scan QR Code</h2>
          </div>
          <button
            onClick={onClose}
            className="w-9 h-9 border border-stone-700 text-stone-300 hover:border-stone-400 font-mono"
          >
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!scanResult ? (
            <>
              {error ? (
                <div className="border border-red-900 bg-red-950/40 p-4 font-mono text-xs text-red-300">
                  {error}
                </div>
              ) : (
                <div className="relative bg-black aspect-square overflow-hidden">
                  <video ref={videoRef} className="w-full h-full object-cover" />
                </div>
              )}
              <p className="font-mono text-[11px] text-stone-500 leading-relaxed">
                Point your camera at the QR code on a label. {hasCamera && "Allow camera access if prompted."}
              </p>
            </>
          ) : (
            <>
              {scanResult.payload ? (
                <div className="space-y-3">
                  <div
                    className={`border p-4 ${
                      matched ? "border-emerald-700 bg-emerald-950/30" : "border-amber-700 bg-amber-950/20"
                    }`}
                  >
                    <div className={`font-mono text-[10px] tracking-[0.3em] mb-1 ${matched ? "text-emerald-400" : "text-amber-400"}`}>
                      {matched ? "✓ MATCHED IN INVENTORY" : "⚠ NOT IN LOCAL INVENTORY"}
                    </div>
                    <div className="font-display text-2xl text-stone-100">
                      {scanResult.payload.meat} · {scanResult.payload.cut}
                    </div>
                    <div className="font-mono text-xs text-stone-400 mt-2 space-y-0.5">
                      <div>Packed: {scanResult.payload.packed}</div>
                      <div>Use by: {scanResult.payload.useBy}</div>
                      {scanResult.payload.weight && <div>Weight: {scanResult.payload.weight}</div>}
                      {scanResult.payload.units && <div>Units: {scanResult.payload.units}</div>}
                      <div>Lot №: {scanResult.payload.lot}</div>
                    </div>
                    {matched && matched.checked && (
                      <div className="mt-3 font-mono text-[10px] text-stone-500">
                        Already marked as used.
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {matched ? (
                      <button
                        onClick={onCheckOut}
                        className="font-mono uppercase tracking-widest text-xs py-3 bg-stone-100 text-stone-900 hover:bg-amber-200"
                      >
                        {matched.checked ? "Mark as available" : "Check out / Mark used"}
                      </button>
                    ) : (
                      <button
                        disabled
                        className="font-mono uppercase tracking-widest text-xs py-3 border border-stone-800 text-stone-700 cursor-not-allowed"
                      >
                        No match to update
                      </button>
                    )}
                    <button
                      onClick={onClearResult}
                      className="font-mono uppercase tracking-widest text-xs py-3 border border-stone-600 text-stone-200 hover:bg-stone-900"
                    >
                      Scan another
                    </button>
                  </div>
                </div>
              ) : (
                <div className="border border-amber-700 bg-amber-950/20 p-4 space-y-3">
                  <div className="font-mono text-[10px] tracking-[0.3em] text-amber-400">UNRECOGNIZED CODE</div>
                  <div className="font-mono text-xs text-stone-300 break-all">
                    {scanResult.raw || "Could not decode this QR."}
                  </div>
                  <button
                    onClick={onClearResult}
                    className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-600 text-stone-200 hover:bg-stone-900"
                  >
                    Scan another
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [brand, setBrand] = useState(DEFAULT_BRAND);
  const [brandLoaded, setBrandLoaded] = useState(false);
  const [meatKey, setMeatKey] = useState("BEEF");
  const [cut, setCut] = useState("Ribeye");
  const [packedDate, setPackedDate] = useState(todayISO());
  const [useByDate, setUseByDate] = useState(addDays(todayISO(), 365));
  const [weight, setWeight] = useState("");
  const [units, setUnits] = useState("");
  const [lot, setLot] = useState("");
  const [size, setSize] = useState("compact");
  const [showPrinters, setShowPrinters] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savedPrint, setSavedPrint] = useState(false);
  const [section, setSection] = useState("design");
  const [inventory, setInventory] = useState([]);
  const [sortBy, setSortBy] = useState("addedAt");
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [addedToInventory, setAddedToInventory] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [showScanner, setShowScanner] = useState(false);
  const [scanResult, setScanResult] = useState(null); // { matched, payload }
  const [currentUserEmail, setCurrentUserEmail] = useState(null);
  const [workspaceId, setWorkspaceId] = useState(null);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [workspaces, setWorkspaces] = useState([]); // [{ id, name, role, ownerEmail }]
  const [members, setMembers] = useState([]); // [{ user_id, email, role, joined_at }]
  const [pendingShares, setPendingShares] = useState([]); // [{ id, target_email, created_at }]
  const [shareFeedback, setShareFeedback] = useState(null); // { kind: 'ok'|'err', text }
  const [inventoryView, setInventoryView] = useState("yours"); // 'yours' | 'shared'
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [shareEmailInput, setShareEmailInput] = useState("");
  const [cutsManagerProtein, setCutsManagerProtein] = useState("BEEF");
  const [newCutInput, setNewCutInput] = useState("");
  const [fishSubtab, setFishSubtab] = useState("saltwater");
  const [newProteinInput, setNewProteinInput] = useState("");
  const [newProteinCode, setNewProteinCode] = useState("");
  const [openCustomizeSection, setOpenCustomizeSection] = useState("logo");
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [onboardingStep, setOnboardingStep] = useState(0);
  const onboardingChecked = useRef(false);
  const fileInputRef = useRef(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setCurrentUserEmail(data.user?.email || null));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, sess) =>
      setCurrentUserEmail(sess?.user?.email || null)
    );
    return () => sub.subscription.unsubscribe();
  }, []);

  // Resolve the user's workspaces. The user can belong to many (their own + any
  // they've been invited to). Active workspace is remembered in localStorage.
  const fetchWorkspaces = async () => {
    const { data: u } = await supabase.auth.getUser();
    const uid = u?.user?.id;
    if (!uid) return [];
    const { data, error } = await supabase
      .from("workspace_members")
      .select("workspace_id, role, joined_at, workspaces(id, name)")
      .eq("user_id", uid)
      .order("joined_at", { ascending: true });
    if (error || !data) return [];
    return data.map((r) => ({
      id: r.workspace_id,
      name: r.workspaces?.name || "Workspace",
      role: r.role,
      joinedAt: r.joined_at,
    }));
  };

  useEffect(() => {
    if (!currentUserEmail) {
      setWorkspaceId(null);
      setWorkspaces([]);
      setWorkspaceLoaded(false);
      return;
    }
    let alive = true;
    (async () => {
      let list = [];
      // Retry briefly: fresh signup may race the auto-workspace trigger.
      for (let i = 0; i < 8 && alive; i++) {
        list = await fetchWorkspaces();
        if (list.length > 0) break;
        await new Promise((r) => setTimeout(r, 350));
      }
      if (!alive) return;
      if (list.length === 0) {
        // Trigger didn't fire — create our own workspace as fallback.
        const { data: u } = await supabase.auth.getUser();
        const uid = u?.user?.id;
        if (!uid) return;
        const { data: newWs } = await supabase
          .from("workspaces")
          .insert({ owner_id: uid, name: "My Workspace" })
          .select("id, name")
          .single();
        if (newWs?.id && alive) {
          await supabase.from("workspace_members").insert({ workspace_id: newWs.id, user_id: uid, role: "owner" });
          await supabase.from("brand_profile").insert({ workspace_id: newWs.id });
          list = [{ id: newWs.id, name: newWs.name, role: "owner" }];
        }
      }
      if (!alive) return;
      setWorkspaces(list);
      let active = null;
      try {
        const stored = localStorage.getItem("active_workspace_id");
        if (stored && list.some((w) => w.id === stored)) active = stored;
      } catch {}
      if (!active) active = list[0]?.id || null;
      setWorkspaceId(active);
      const activeRow = list.find((w) => w.id === active);
      setInventoryView(activeRow && activeRow.role !== "owner" ? "shared" : "yours");
      setWorkspaceLoaded(true);
    })();
    return () => { alive = false; };
  }, [currentUserEmail]);

  const switchWorkspace = (newId) => {
    if (!newId || newId === workspaceId) return;
    if (!workspaces.some((w) => w.id === newId)) return;
    try { localStorage.setItem("active_workspace_id", newId); } catch {}
    setWorkspaceId(newId);
  };

  const activeWorkspace = workspaces.find((w) => w.id === workspaceId) || null;
  const isOwner = activeWorkspace?.role === "owner";
  const ownedWorkspaces = workspaces.filter((w) => w.role === "owner");
  const sharedWorkspaces = workspaces.filter((w) => w.role !== "owner");

  // Load members + pending shares for the active workspace.
  const refreshTeam = async () => {
    if (!workspaceId) return;
    const [{ data: m }, { data: ps }] = await Promise.all([
      supabase.rpc("get_workspace_members", { ws_id: workspaceId }),
      supabase
        .from("pending_shares")
        .select("id, target_email, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false }),
    ]);
    setMembers(Array.isArray(m) ? m : []);
    setPendingShares(Array.isArray(ps) ? ps : []);
  };

  useEffect(() => {
    if (!workspaceId) {
      setMembers([]);
      setPendingShares([]);
      return;
    }
    refreshTeam();
  }, [workspaceId]);

  const submitShareEmail = async () => {
    const email = shareEmailInput.trim().toLowerCase();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setShareFeedback({ kind: "err", text: "Enter a valid email address." });
      return;
    }
    if (!workspaceId || !isOwner) {
      setShareFeedback({ kind: "err", text: "Only the owner can share this inventory." });
      return;
    }
    const { data, error } = await supabase.rpc("share_workspace_with_email", {
      ws_id: workspaceId,
      member_email: email,
    });
    if (error) {
      const msg = error.message || "";
      let text = "Failed to share.";
      if (msg.includes("not_owner")) text = "Only the owner can share.";
      else if (msg.includes("auth")) text = "Sign in first.";
      else text = msg;
      setShareFeedback({ kind: "err", text });
      return;
    }
    setShareEmailInput("");
    if (data?.status === "added") {
      setShareFeedback({ kind: "ok", text: `${email} now has access. They'll see it the next time they sign in.` });
    } else if (data?.status === "already_member") {
      setShareFeedback({ kind: "ok", text: `${email} already has access.` });
    } else if (data?.status === "pending") {
      // Send a Supabase magic-link signup email so the invitee can create
      // their account with one click. The DB trigger auto-adds them on signup.
      const { error: otpErr } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: window.location.origin,
        },
      });
      if (otpErr) {
        setShareFeedback({
          kind: "ok",
          text: `${email} is invited but the email couldn't be sent (${otpErr.message}). Send them this app's URL manually — they'll be added when they sign up.`,
        });
      } else {
        setShareFeedback({
          kind: "ok",
          text: `Invitation email sent to ${email}. They'll be added automatically when they sign up.`,
        });
      }
    }
    refreshTeam();
  };

  const removeMember = async (memberUserId) => {
    if (!workspaceId || !isOwner) return;
    if (!confirm("Remove this person from your inventory?")) return;
    const { error } = await supabase
      .from("workspace_members")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("user_id", memberUserId);
    if (error) {
      setShareFeedback({ kind: "err", text: error.message || "Failed to remove." });
      return;
    }
    refreshTeam();
  };

  const cancelPendingShare = async (id) => {
    const { error } = await supabase.from("pending_shares").delete().eq("id", id);
    if (error) {
      setShareFeedback({ kind: "err", text: error.message || "Failed to cancel." });
      return;
    }
    refreshTeam();
  };

  const leaveWorkspace = async () => {
    if (!workspaceId || isOwner) return;
    if (!confirm("Leave this shared inventory? You'll lose access to it.")) return;
    const { data: u } = await supabase.auth.getUser();
    const uid = u?.user?.id;
    if (!uid) return;
    const { error } = await supabase
      .from("workspace_members")
      .delete()
      .eq("workspace_id", workspaceId)
      .eq("user_id", uid);
    if (error) {
      setShareFeedback({ kind: "err", text: error.message || "Failed to leave." });
      return;
    }
    try { localStorage.removeItem("active_workspace_id"); } catch {}
    const list = await fetchWorkspaces();
    setWorkspaces(list);
    setInventoryView("yours");
    setWorkspaceId(list.find((w) => w.role === "owner")?.id || list[0]?.id || null);
  };

  // Switch the active workspace to match the inventory view tab.
  const setInventoryViewAndWorkspace = (view) => {
    setInventoryView(view);
    if (view === "yours") {
      const ownId = ownedWorkspaces[0]?.id;
      if (ownId && ownId !== workspaceId) {
        try { localStorage.setItem("active_workspace_id", ownId); } catch {}
        setWorkspaceId(ownId);
      }
    } else {
      // Pick the remembered shared workspace if still valid, else first.
      let target = null;
      try {
        const stored = localStorage.getItem("active_shared_workspace_id");
        if (stored && sharedWorkspaces.some((w) => w.id === stored)) target = stored;
      } catch {}
      if (!target) target = sharedWorkspaces[0]?.id || null;
      if (target && target !== workspaceId) {
        try { localStorage.setItem("active_workspace_id", target); } catch {}
        setWorkspaceId(target);
      }
    }
  };

  const switchSharedWorkspace = (id) => {
    if (!id || !sharedWorkspaces.some((w) => w.id === id)) return;
    try {
      localStorage.setItem("active_shared_workspace_id", id);
      localStorage.setItem("active_workspace_id", id);
    } catch {}
    setWorkspaceId(id);
  };

  // Tracks the last successfully-saved brand state so we don't echo no-op writes
  // and don't accidentally overwrite real DB data with defaults on a failed load.
  const lastBrandSaveRef = useRef("");

  // Load workspace-scoped brand from Supabase + subscribe to remote changes
  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    (async () => {
      const { data, error } = await supabase
        .from("brand_profile")
        .select("*")
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (!alive) return;
      if (error) {
        // Don't overwrite the DB with defaults if the load failed.
        // Seed lastBrandSaveRef so auto-save sees no diff and stays quiet.
        console.error("Brand load failed:", error);
        const fresh = { ...DEFAULT_BRAND };
        setBrand(fresh);
        lastBrandSaveRef.current = JSON.stringify(brandToRow(fresh));
      } else if (data) {
        const loaded = { ...DEFAULT_BRAND, ...brandFromRow(data) };
        setBrand(loaded);
        // Mark loaded data as already saved so auto-save doesn't echo it back.
        lastBrandSaveRef.current = JSON.stringify(brandToRow(loaded));
      } else {
        // No row exists for this workspace — create one and seed ref.
        await supabase.from("brand_profile").insert({ workspace_id: workspaceId });
        const fresh = { ...DEFAULT_BRAND };
        setBrand(fresh);
        lastBrandSaveRef.current = JSON.stringify(brandToRow(fresh));
      }
      setBrandLoaded(true);
    })();
    try {
      const storedPrint = localStorage.getItem("print-options-v1");
      if (storedPrint) {
        const parsed = JSON.parse(storedPrint);
        if (parsed.size && SIZES[parsed.size]) setSize(parsed.size);
      }
    } catch {}

    const channel = supabase
      .channel(`brand-profile-rt-${workspaceId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "brand_profile", filter: `workspace_id=eq.${workspaceId}` },
        (payload) => {
          if (payload.new) {
            const next = { ...DEFAULT_BRAND, ...brandFromRow(payload.new) };
            setBrand(next);
            // Echo guard: mirror the just-received row into the save tracker
            // so the auto-save effect doesn't re-PATCH on its next tick.
            lastBrandSaveRef.current = JSON.stringify(brandToRow(next));
          }
        }
      )
      .subscribe();

    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!brandLoaded) return;
    try {
      localStorage.setItem("print-options-v1", JSON.stringify({ size }));
    } catch {}
  }, [size, brandLoaded]);

  // Load workspace-scoped inventory from Supabase + subscribe to changes
  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    const refetch = async () => {
      const { data, error } = await supabase
        .from("inventory")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("added_at", { ascending: false });
      if (!alive) return;
      if (!error && Array.isArray(data)) setInventory(data.map(itemFromRow));
    };
    refetch().then(() => alive && setInventoryLoaded(true));

    const channel = supabase
      .channel(`inventory-rt-${workspaceId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "inventory", filter: `workspace_id=eq.${workspaceId}` },
        () => { refetch(); }
      )
      .subscribe();

    // Handle inbound QR scan via URL hash (when QR code is opened in browser)
    const hash = window.location.hash;
    if (hash.startsWith("#scan=")) {
      const payload = decodeScanPayload(hash.slice(6));
      if (payload) {
        setSection("inventory");
        setScanResult({ payload, fromUrl: true });
        history.replaceState(null, "", window.location.pathname);
      }
    }

    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
  }, [workspaceId]);

  // Match a scan payload against current inventory (by lot, then meat+packed+cut combo).
  const matchScanToInventory = (payload, inv) => {
    if (!payload) return null;
    return (
      inv.find((it) => it.lot === payload.lot) ||
      inv.find(
        (it) => it.meat === payload.meat && it.packed === payload.packed && it.cut === payload.cut
      ) ||
      null
    );
  };

  const handleScanResult = (rawText) => {
    let payload = null;
    if (rawText.includes("#scan=")) {
      payload = decodeScanPayload(rawText.split("#scan=")[1]);
    } else {
      // Try direct base64 JSON or raw JSON
      try { payload = JSON.parse(rawText); } catch {}
      if (!payload) payload = decodeScanPayload(rawText);
    }
    if (!payload) {
      setScanResult({ payload: null, raw: rawText });
      return;
    }
    setScanResult({ payload });
  };

  const checkOutMatched = () => {
    if (!scanResult?.payload) return;
    const match = matchScanToInventory(scanResult.payload, inventory);
    if (match) toggleInventoryItem(match.id);
    setScanResult(null);
    setShowScanner(false);
  };

  const addToInventory = async () => {
    if (!workspaceId) return;
    const row = {
      workspace_id: workspaceId,
      meat: meat.label,
      meat_key: meatKey,
      cut,
      packed: packedDate,
      use_by: useByDate,
      weight: weight || "",
      units: units || "",
      lot: lotDisplay,
      checked: false,
    };
    const { data, error } = await supabase.from("inventory").insert(row).select().single();
    if (error) { console.error("Add failed:", error); return; }
    // Optimistic insert ahead of realtime echo
    setInventory((prev) => (prev.some((it) => it.id === data.id) ? prev : [itemFromRow(data), ...prev]));
    // Clear per-item fields so the next label starts blank for weight/units (protein/cut/dates remain).
    setWeight("");
    setUnits("");
    setAddedToInventory(true);
    setTimeout(() => setAddedToInventory(false), 2000);
  };

  const toggleInventoryItem = async (id) => {
    const cur = inventory.find((it) => it.id === id);
    if (!cur) return;
    setInventory((prev) => prev.map((it) => (it.id === id ? { ...it, checked: !it.checked } : it)));
    const { error } = await supabase.from("inventory").update({ checked: !cur.checked }).eq("id", id);
    if (error) console.error("Toggle failed:", error);
  };

  const removeInventoryItem = async (id) => {
    setInventory((prev) => prev.filter((it) => it.id !== id));
    if (editingId === id) {
      setEditingId(null);
      setEditDraft(null);
    }
    const { error } = await supabase.from("inventory").delete().eq("id", id);
    if (error) console.error("Delete failed:", error);
  };

  const startEditItem = (item) => {
    setEditingId(item.id);
    setEditDraft({ ...item });
  };

  // Reprint a label from an existing inventory item — populates the label form,
  // triggers print, then returns to the Inventory tab.
  const printInventoryItem = (item) => {
    setMeatKey(item.meatKey);
    setCut(item.cut);
    setPackedDate(item.packed);
    setUseByDate(item.useBy);
    setWeight(item.weight || "");
    setUnits(item.units || "");
    setLot(item.lot || "");
    setSection("design");
    setTimeout(() => {
      window.print();
      setSection("inventory");
    }, 250);
  };

  const cancelEditItem = () => {
    setEditingId(null);
    setEditDraft(null);
  };

  const saveEditItem = async () => {
    if (!editDraft) return;
    const m = meats[editDraft.meatKey];
    const meatLabel = m ? m.label : editDraft.meat;
    const updated = { ...editDraft, meat: meatLabel };
    setInventory((prev) => prev.map((it) => (it.id === editingId ? updated : it)));
    const { error } = await supabase
      .from("inventory")
      .update({
        meat: updated.meat,
        meat_key: updated.meatKey,
        cut: updated.cut,
        packed: updated.packed,
        use_by: updated.useBy,
        weight: updated.weight || "",
        units: updated.units || "",
        lot: updated.lot,
      })
      .eq("id", editingId);
    if (error) console.error("Edit save failed:", error);
    setEditingId(null);
    setEditDraft(null);
  };

  const updateDraft = (field, value) => {
    setEditDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
  };

  const clearCheckedInventory = async () => {
    const ids = inventory.filter((it) => it.checked).map((it) => it.id);
    if (ids.length === 0) return;
    setInventory((prev) => prev.filter((it) => !it.checked));
    const { error } = await supabase.from("inventory").delete().in("id", ids);
    if (error) console.error("Clear checked failed:", error);
  };

  const sortedInventory = useMemo(() => {
    const arr = [...inventory];
    arr.sort((a, b) => {
      switch (sortBy) {
        case "packed":
          return b.packed.localeCompare(a.packed);
        case "useBy":
          return a.useBy.localeCompare(b.useBy);
        case "meat":
          return a.meat.localeCompare(b.meat) || a.cut.localeCompare(b.cut);
        case "cut":
          return a.cut.localeCompare(b.cut) || a.meat.localeCompare(b.meat);
        case "addedAt":
        default:
          return b.addedAt.localeCompare(a.addedAt);
      }
    });
    return arr;
  }, [inventory, sortBy]);

  const saveBrand = async () => {
    if (!workspaceId) return;
    const { error } = await supabase
      .from("brand_profile")
      .update(brandToRow(brand))
      .eq("workspace_id", workspaceId);
    if (error) { console.error(error); return; }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const savePrint = () => {
    try {
      localStorage.setItem("print-options-v1", JSON.stringify({ size }));
      setSavedPrint(true);
      setTimeout(() => setSavedPrint(false), 2000);
    } catch (e) { console.error(e); }
  };

  // Debounced auto-save of brand to Supabase (ref declared earlier near brand load)
  useEffect(() => {
    if (!brandLoaded) return;
    if (!workspaceId) return;
    const serialized = JSON.stringify(brandToRow(brand));
    if (serialized === lastBrandSaveRef.current) return;
    const t = setTimeout(async () => {
      const { error } = await supabase
        .from("brand_profile")
        .update(brandToRow(brand))
        .eq("workspace_id", workspaceId);
      if (!error) {
        lastBrandSaveRef.current = serialized;
        setSaved(true);
        setTimeout(() => setSaved(false), 1500);
      } else {
        console.error("Brand save failed:", error);
      }
    }, 700);
    return () => clearTimeout(t);
  }, [brand, brandLoaded, workspaceId]);

  // Built-in proteins + user-added customs merged, with per-protein shelf-life overrides applied.
  const meats = useMemo(() => {
    const overrides = brand.shelfLifeOverrides || {};
    const builtins = Object.fromEntries(
      Object.entries(MEATS).map(([key, m]) => {
        const ov = overrides[key];
        const days = (ov != null && !isNaN(ov)) ? Math.round(Number(ov) * 30) : m.shelfLifeDays;
        return [key, { ...m, shelfLifeDays: days }];
      })
    );
    const customs = (brand.customProteins || []).reduce((acc, p) => {
      if (!p?.key || MEATS[p.key]) return acc;
      acc[p.key] = {
        label: p.label || p.key,
        color: p.color || "#1a1816",
        code: p.code || p.key.slice(0, 2).toUpperCase(),
        shelfLifeDays: Number(p.shelfLifeDays) || 365,
        cuts: [],
        custom: true,
      };
      return acc;
    }, {});
    return { ...builtins, ...customs };
  }, [brand.customProteins, brand.shelfLifeOverrides]);

  const getProteinShelfLifeMonths = (mk) => {
    const cp = (brand.customProteins || []).find((p) => p.key === mk);
    if (cp) return Math.round((Number(cp.shelfLifeDays) || 365) / 30);
    const ov = brand.shelfLifeOverrides?.[mk];
    if (ov != null && !isNaN(ov)) return Number(ov);
    return Math.round((MEATS[mk]?.shelfLifeDays || 365) / 30);
  };

  const setProteinShelfLifeMonths = (mk, months) => {
    const m = Number(months);
    if (isNaN(m) || m < 0) return;
    setBrand((b) => {
      if ((b.customProteins || []).some((p) => p.key === mk)) {
        return {
          ...b,
          customProteins: b.customProteins.map((p) =>
            p.key === mk ? { ...p, shelfLifeDays: Math.round(m * 30) } : p
          ),
        };
      }
      return {
        ...b,
        shelfLifeOverrides: { ...(b.shelfLifeOverrides || {}), [mk]: m },
      };
    });
  };

  const meat = meats[meatKey] || meats.BEEF;
  const accent = brand.accentColor || meat.color;
  // Label is printed B&W on white labels — render all accent strokes/text as black for accurate preview.
  const labelAccent = "#1a1816";
  const sz = SIZES[size];

  const visibleCuts = getCutsFor(meatKey, brand.customCuts);

  const addCustomCut = (mk, raw) => {
    const name = raw.trim();
    if (!name) return;
    setBrand((b) => {
      const norm = normalizeCutsConfig(mk, b.customCuts?.[mk]);
      const knownLower = new Set(
        [...builtinCuts(mk), ...norm.custom].map((c) => c.toLowerCase())
      );
      if (knownLower.has(name.toLowerCase())) return b;
      const newWaterMap = { ...(norm.waterMap || {}) };
      if (mk === "FISH") newWaterMap[name] = fishSubtab;
      return {
        ...b,
        customCuts: {
          ...(b.customCuts || {}),
          [mk]: {
            on: [...norm.on, name],
            custom: [...norm.custom, name],
            waterMap: newWaterMap,
          },
        },
      };
    });
  };

  const toggleCutEnabled = (mk, name) => {
    setBrand((b) => {
      const norm = normalizeCutsConfig(mk, b.customCuts?.[mk]);
      const on = norm.on.includes(name)
        ? norm.on.filter((c) => c !== name)
        : [...norm.on, name];
      return {
        ...b,
        customCuts: {
          ...(b.customCuts || {}),
          [mk]: { on, custom: norm.custom, waterMap: norm.waterMap },
        },
      };
    });
  };

  const removeCustomCut = (mk, name) => {
    setBrand((b) => {
      const norm = normalizeCutsConfig(mk, b.customCuts?.[mk]);
      if (!norm.custom.includes(name)) return b;
      return {
        ...b,
        customCuts: {
          ...(b.customCuts || {}),
          [mk]: {
            on: norm.on.filter((c) => c !== name),
            custom: norm.custom.filter((c) => c !== name),
            waterMap: norm.waterMap,
          },
        },
      };
    });
  };

  // Bulk enable/disable for current view (respects current FISH sub-tab filter).
  const bulkSetCuts = (mk, enable) => {
    setBrand((b) => {
      const norm = normalizeCutsConfig(mk, b.customCuts?.[mk]);
      const all = [...new Set([...builtinCuts(mk), ...norm.custom])];
      let scope = all;
      if (mk === "FISH") {
        const fishWaterMap = norm.waterMap || {};
        const catOf = (name) => fishWaterMap[name] || FISH_WATER_OF[name] || "saltwater";
        scope = all.filter((c) => catOf(c) === fishSubtab);
      }
      const scopeSet = new Set(scope);
      const on = enable
        ? [...new Set([...norm.on, ...scope])]
        : norm.on.filter((c) => !scopeSet.has(c));
      return {
        ...b,
        customCuts: {
          ...(b.customCuts || {}),
          [mk]: { on, custom: norm.custom, waterMap: norm.waterMap },
        },
      };
    });
  };

  const resetProteinCuts = (mk) => {
    setBrand((b) => {
      const next = { ...(b.customCuts || {}) };
      delete next[mk];
      return { ...b, customCuts: next };
    });
  };

  const addCustomProtein = (label, code) => {
    const trimmed = (label || "").trim();
    if (!trimmed) return;
    setBrand((b) => {
      const customs = b.customProteins || [];
      const existingKeys = new Set(customs.map((p) => p.key));
      let base = trimmed.toUpperCase().replace(/[^A-Z]/g, "") || "CUSTOM";
      let key = base;
      let n = 2;
      while (existingKeys.has(key) || MEATS[key]) {
        key = `${base}${n++}`;
      }
      const codeClean = ((code || "").trim() || trimmed.slice(0, 2)).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "XX";
      const newProtein = { key, label: trimmed, code: codeClean, shelfLifeDays: 365, color: "#1a1816" };
      return { ...b, customProteins: [...customs, newProtein] };
    });
  };

  const removeCustomProtein = (key) => {
    if (!confirm(`Remove custom protein "${key}"? Any cuts you added for it will also be removed.`)) return;
    setBrand((b) => {
      const customs = (b.customProteins || []).filter((p) => p.key !== key);
      const newCuts = { ...(b.customCuts || {}) };
      delete newCuts[key];
      return { ...b, customProteins: customs, customCuts: newCuts };
    });
    if (cutsManagerProtein === key) setCutsManagerProtein("BEEF");
  };

  // Show onboarding once per user email — fires on first sign-in, can be re-launched
  // anytime via the "Take the setup tour" button in Customize.
  useEffect(() => {
    if (!currentUserEmail || onboardingChecked.current) return;
    onboardingChecked.current = true;
    const dismissed = localStorage.getItem(`onboardingDismissed:${currentUserEmail}`) === "true";
    if (!dismissed) {
      setShowOnboarding(true);
      setOnboardingStep(0);
    }
  }, [currentUserEmail]);

  const dismissOnboarding = () => {
    if (currentUserEmail) {
      localStorage.setItem(`onboardingDismissed:${currentUserEmail}`, "true");
    }
    setShowOnboarding(false);
  };

  const cutsConfigDirty = (mk) => {
    const cfg = brand.customCuts?.[mk];
    if (!cfg) return false;
    const n = normalizeCutsConfig(mk, cfg);
    return n.on.length > 0 || n.custom.length > 0;
  };

  const handleMeatChange = (key) => {
    setMeatKey(key);
    const cuts = getCutsFor(key, brand.customCuts);
    setCut(cuts[0] || "");
    setUseByDate(addDays(packedDate, (meats[key]?.shelfLifeDays) || 365));
  };

  const handlePackedChange = (val) => {
    setPackedDate(val);
    setUseByDate(addDays(val, meat.shelfLifeDays));
  };

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const resized = await resizeImage(file, 400);
      setBrand((b) => ({ ...b, logo: resized }));
    } catch (err) { console.error(err); }
  };

  const lotDisplay = useMemo(() => {
    if (lot) return lot;
    return `${meat.code}-${packedDate.replace(/-/g, "").slice(2)}`;
  }, [lot, meat.code, packedDate]);

  const labelScanUrl = useMemo(
    () =>
      buildScanUrl({
        meat: meat.label,
        cut,
        packed: packedDate,
        useBy: useByDate,
        weight: weight || "",
        units: units || "",
        lot: lotDisplay,
      }),
    [meat.label, cut, packedDate, useByDate, weight, units, lotDisplay]
  );

  const handlePrint = () => {
    addToInventory();
    window.print();
  };

  const resetBrand = () => {
    if (confirm("Reset all branding to defaults? This will remove your logo.")) {
      setBrand(DEFAULT_BRAND);
    }
  };

  const isCompact = size === "compact";

  return (
    <div className="min-h-screen w-full" style={{ background: "#1a1816" }}>
      {/* SVG filters for distressed/worn ink effect */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <defs>
          <filter id="worn-ink" x="-2%" y="-2%" width="104%" height="104%">
            <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="3" result="n1" />
            <feDisplacementMap in="SourceGraphic" in2="n1" scale="1.4" result="warped" />
            <feTurbulence type="fractalNoise" baseFrequency="0.5" numOctaves="1" seed="7" result="n2" />
            <feColorMatrix
              in="n2"
              values="0 0 0 0 0
                      0 0 0 0 0
                      0 0 0 0 0
                      -10 0 0 0 6.2"
              result="spots"
            />
            <feComposite in="warped" in2="spots" operator="in" />
          </filter>
          <filter id="worn-ink-light" x="-2%" y="-2%" width="104%" height="104%">
            <feTurbulence type="fractalNoise" baseFrequency="1" numOctaves="2" seed="5" result="n1" />
            <feDisplacementMap in="SourceGraphic" in2="n1" scale="0.8" />
          </filter>
        </defs>
      </svg>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Ultra&family=Roboto+Slab:wght@500;700;900&family=IBM+Plex+Mono:wght@400;500;600;700&display=swap');

        .font-display { font-family: 'Ultra', 'Roboto Slab', serif; font-weight: 400; }
        .font-slab { font-family: 'Roboto Slab', serif; font-weight: 900; }
        .font-mono { font-family: 'IBM Plex Mono', monospace; }
        .distressed { filter: url(#worn-ink); }
        .distressed-light { filter: url(#worn-ink-light); }

        .paper {
          background-color: #ffffff;
        }
        .stamp-border {
          border: 2px solid #1a1816;
          box-shadow: inset 0 0 0 4px #ffffff, inset 0 0 0 5px #1a1816;
        }
        .pill { transition: all 0.15s ease; }
        .pill:hover { transform: translateY(-1px); }
        input[type="date"]::-webkit-calendar-picker-indicator { filter: invert(0.7); cursor: pointer; }
        input[type="color"] { -webkit-appearance: none; border: none; background: transparent; cursor: pointer; }
        input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
        input[type="color"]::-webkit-color-swatch { border: 1px solid #44403c; border-radius: 0; }

        .screen-hide-preview { display: none; }
        @media print {
          body * { visibility: hidden; }
          .print-area, .print-area * { visibility: visible; }
          .print-area { position: absolute; left: 0; top: 0; display: flex !important; }
          .screen-hide-preview { display: flex !important; }
          .no-print { display: none !important; }
          .label-card {
            width: ${isCompact ? "2in" : "4in"} !important;
            height: ${isCompact ? "4in" : "6in"} !important;
            box-shadow: none !important;
            border: 1px solid #1a1816 !important;
          }
        }

        .scroll-section::-webkit-scrollbar { width: 6px; }
        .scroll-section::-webkit-scrollbar-track { background: transparent; }
        .scroll-section::-webkit-scrollbar-thumb { background: #44403c; border-radius: 3px; }
      `}</style>

      <div className="max-w-7xl mx-auto px-4 md:px-6 py-6 md:py-10">
        {/* Header */}
        <div className="no-print mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-stone-700 pb-5">
          <div>
            <div className="font-mono text-[10px] tracking-[0.3em] text-stone-500 mb-1 flex items-center gap-3">
              MEAT LABEL STUDIO
              {saved && <span className="text-emerald-400 normal-case tracking-normal">✓ saved</span>}
            </div>
            <h1 className="font-display text-2xl md:text-4xl text-stone-100 leading-none">
              Design. Brand. Print.
            </h1>
          </div>
          <div className="flex gap-2 items-center">
            {currentUserEmail && (
              <span className="hidden md:inline font-mono text-[10px] tracking-widest text-stone-500 mr-2">
                {currentUserEmail}
              </span>
            )}
            <button
              onClick={() => setShowPrinters(true)}
              className="font-mono uppercase tracking-widest text-xs md:text-sm border border-stone-600 text-stone-200 px-4 py-2.5 hover:border-stone-300 hover:bg-stone-900 transition-colors"
            >
              Printer Guide
            </button>
            <button
              onClick={() => supabase.auth.signOut()}
              className="font-mono uppercase tracking-widest text-xs border border-stone-700 text-stone-400 px-3 py-2.5 hover:border-red-700 hover:text-red-400 transition-colors"
              title="Sign out"
            >
              Sign Out
            </button>
          </div>
        </div>

        <div className="grid lg:grid-cols-[380px_1fr] gap-6 md:gap-10">
          {/* Controls */}
          <div className="no-print">
            {/* Tab switcher */}
            <div className="flex gap-1 mb-6 border border-stone-800 p-1">
              {[
                { id: "design", label: "+ Create" },
                { id: "inventory", label: "Inventory" },
                { id: "brand", label: "Customize" },
                { id: "print", label: "Print Options" },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setSection(t.id)}
                  className={`flex-1 font-mono uppercase tracking-widest text-xs py-2.5 transition-colors ${
                    section === t.id ? "bg-stone-100 text-stone-900" : "text-stone-400 hover:text-stone-200"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="space-y-7">
              {section === "design" && (
                <>
                  <section>
                    <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                      01 — SELECT PROTEIN
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {Object.entries(meats).map(([key, m]) => {
                        const active = key === meatKey;
                        return (
                          <button
                            key={key}
                            onClick={() => handleMeatChange(key)}
                            className={`pill font-mono uppercase tracking-widest text-xs py-3 border ${
                              active
                                ? "bg-stone-100 text-stone-900 border-stone-100"
                                : "bg-transparent text-stone-300 border-stone-700 hover:border-stone-400"
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  <section>
                    <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                      02 — SELECT {cutTerm(meatKey)}
                    </label>
                    {visibleCuts.length === 0 ? (
                      <div className="border border-dashed border-stone-700 p-4 space-y-3">
                        <p className="font-mono text-[11px] text-stone-400 leading-relaxed">
                          No {cutTerm(meatKey, true).toLowerCase()} enabled for {meat.label}. Head to <span className="text-stone-200">Customize</span> to turn on the ones you carry — or add custom entries.
                        </p>
                        <button
                          type="button"
                          onClick={() => { setSection("brand"); setCutsManagerProtein(meatKey); }}
                          className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-600 text-stone-100 hover:bg-stone-900 transition-colors"
                        >
                          → Manage {meat.label} {cutTerm(meatKey, true).toLowerCase()}
                        </button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {visibleCuts.map((c) => {
                          const active = c === cut;
                          return (
                            <button
                              key={c}
                              onClick={() => setCut(c)}
                              className={`font-mono text-sm px-3 py-1.5 border ${
                                active
                                  ? "bg-stone-100 text-stone-900 border-stone-100"
                                  : "bg-transparent text-stone-300 border-stone-700 hover:border-stone-400"
                              }`}
                            >
                              {c}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  <section className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                        03 — PACKED
                      </label>
                      <input
                        type="date"
                        value={packedDate}
                        onChange={(e) => handlePackedChange(e.target.value)}
                        className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                      />
                    </div>
                    <div>
                      <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                        04 — USE BY
                      </label>
                      <input
                        type="date"
                        value={useByDate}
                        onChange={(e) => setUseByDate(e.target.value)}
                        className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                      />
                    </div>
                  </section>

                  <section className="space-y-4 pt-2 border-t border-stone-800">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="font-mono text-[11px] tracking-[0.25em] block mb-3 mt-4" style={{color: "#C5A046"}}>
                          WEIGHT
                        </label>
                        <input
                          type="text"
                          placeholder="1.2 lb"
                          value={weight}
                          onChange={(e) => setWeight(e.target.value)}
                          className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-mono text-[11px] tracking-[0.25em] block mb-3 mt-4" style={{color: "#C5A046"}}>
                          UNITS
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. 4"
                          value={units}
                          onChange={(e) => setUnits(e.target.value)}
                          className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                        LOT №
                      </label>
                      <input
                        type="text"
                        placeholder="auto"
                        value={lot}
                        onChange={(e) => setLot(e.target.value)}
                        className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                      />
                    </div>
                  </section>

                  <p className="font-mono text-[11px] text-stone-600 leading-relaxed">
                    Use-by defaults to {Math.round(meat.shelfLifeDays / 30)} months from packed (frozen storage). Override anytime.
                  </p>

                  <button
                    onClick={addToInventory}
                    disabled={addedToInventory}
                    className={`w-full font-mono uppercase tracking-widest text-sm py-3 transition-colors ${
                      addedToInventory
                        ? "bg-emerald-700 text-stone-50 border border-emerald-700"
                        : "bg-black hover:opacity-90"
                    }`}
                    style={!addedToInventory ? { color: "#C5A046", borderColor: "#57534e", borderWidth: 1, borderStyle: "solid" } : undefined}
                  >
                    {addedToInventory ? `✓ Added to Inventory (${inventory.length})` : "+ Add to Inventory"}
                  </button>

                  <button
                    onClick={handlePrint}
                    className="w-full font-mono uppercase tracking-widest text-sm py-3.5 text-stone-900 hover:opacity-90 transition-opacity"
                    style={{ background: "#C5A046" }}
                  >
                    Print and Add to Inventory
                  </button>
                </>
              )}

              {section === "inventory" && (
                <>
                  {/* YOUR / SHARED WITH YOU toggle */}
                  <div className="flex border border-stone-800">
                    <button
                      type="button"
                      onClick={() => setInventoryViewAndWorkspace("yours")}
                      className={`flex-1 font-mono uppercase tracking-widest text-[11px] py-2.5 transition-colors ${
                        inventoryView === "yours"
                          ? "bg-stone-100 text-stone-900"
                          : "text-stone-400 hover:text-stone-200"
                      }`}
                    >
                      Your Inventory
                    </button>
                    <button
                      type="button"
                      onClick={() => setInventoryViewAndWorkspace("shared")}
                      className={`flex-1 font-mono uppercase tracking-widest text-[11px] py-2.5 transition-colors ${
                        inventoryView === "shared"
                          ? "bg-stone-100 text-stone-900"
                          : "text-stone-400 hover:text-stone-200"
                      }`}
                    >
                      Shared with You
                      {sharedWorkspaces.length > 0 && (
                        <span className="ml-1 text-[9px] opacity-70">({sharedWorkspaces.length})</span>
                      )}
                    </button>
                  </div>

                  {shareFeedback && (
                    <div
                      className={`border p-2 font-mono text-[10px] ${
                        shareFeedback.kind === "ok"
                          ? "border-emerald-900 bg-emerald-950/40 text-emerald-300"
                          : "border-red-900 bg-red-950/40 text-red-300"
                      }`}
                    >
                      {shareFeedback.text}
                      <button
                        type="button"
                        onClick={() => setShareFeedback(null)}
                        className="float-right text-stone-500 hover:text-stone-200"
                      >
                        ×
                      </button>
                    </div>
                  )}

                  {inventoryView === "yours" && (
                    <>
                      <button
                        type="button"
                        onClick={() => { setShareModalOpen((v) => !v); setShareFeedback(null); }}
                        className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-600 text-stone-200 hover:border-stone-300 hover:bg-stone-900 transition-colors"
                      >
                        {shareModalOpen ? "× Cancel" : "+ Share Inventory"}
                      </button>

                      {shareModalOpen && (
                        <div className="border border-stone-800 p-3 space-y-2">
                          <div className="font-mono text-[10px] tracking-[0.25em] text-stone-500">
                            SHARE WITH (EMAIL)
                          </div>
                          <div className="flex gap-2">
                            <input
                              type="email"
                              autoFocus
                              value={shareEmailInput}
                              onChange={(e) => setShareEmailInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") { e.preventDefault(); submitShareEmail(); }
                              }}
                              placeholder="name@example.com"
                              className="flex-1 bg-transparent border border-stone-700 px-3 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                            />
                            <button
                              type="button"
                              onClick={submitShareEmail}
                              className="font-mono uppercase tracking-widest text-[11px] px-4 border border-stone-300 bg-stone-100 text-stone-900 hover:bg-amber-200"
                            >
                              Share
                            </button>
                          </div>
                          <p className="font-mono text-[10px] text-stone-600 leading-relaxed">
                            They'll see this inventory under "Shared with You" the next time they sign in. If they don't have an account yet, they'll get access automatically when they sign up with this email.
                          </p>
                        </div>
                      )}

                      {(members.length > 1 || pendingShares.length > 0) && (
                        <div className="border border-stone-800 p-3 space-y-2">
                          <div className="font-mono text-[10px] tracking-[0.25em] text-stone-500">
                            PEOPLE WITH ACCESS
                          </div>
                          {members.map((m) => (
                            <div key={m.user_id} className="flex items-center justify-between gap-2">
                              <div className="font-mono text-xs text-stone-200 truncate">
                                {m.email}
                                <span className="text-stone-500 ml-2 text-[10px] uppercase tracking-widest">
                                  {m.role === "owner" ? "you" : "member"}
                                </span>
                              </div>
                              {m.role !== "owner" && (
                                <button
                                  type="button"
                                  onClick={() => removeMember(m.user_id)}
                                  className="font-mono uppercase tracking-widest text-[10px] text-stone-500 hover:text-red-400"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          ))}
                          {pendingShares.map((p) => (
                            <div key={p.id} className="flex items-center justify-between gap-2">
                              <div className="font-mono text-xs text-stone-400 truncate">
                                {p.target_email}
                                <span className="text-stone-500 ml-2 text-[10px] uppercase tracking-widest">
                                  pending signup
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => cancelPendingShare(p.id)}
                                className="font-mono uppercase tracking-widest text-[10px] text-stone-500 hover:text-red-400"
                              >
                                Cancel
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {inventoryView === "shared" && sharedWorkspaces.length === 0 && (
                    <div className="border border-dashed border-stone-800 p-6 text-center">
                      <p className="font-mono text-[11px] text-stone-600 leading-relaxed">
                        No shared inventories yet. When someone shares theirs with you, it'll show up here.
                      </p>
                    </div>
                  )}

                  {inventoryView === "shared" && sharedWorkspaces.length > 0 && (
                    <div className="border border-stone-800 p-3 space-y-2">
                      <div className="font-mono text-[10px] tracking-[0.25em] text-stone-500">
                        VIEWING
                      </div>
                      {sharedWorkspaces.length === 1 ? (
                        <div className="font-mono text-sm text-stone-100">{sharedWorkspaces[0].name}</div>
                      ) : (
                        <select
                          value={workspaceId || ""}
                          onChange={(e) => switchSharedWorkspace(e.target.value)}
                          className="w-full bg-transparent border border-stone-700 px-3 py-2 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                        >
                          {sharedWorkspaces.map((w) => (
                            <option key={w.id} value={w.id} className="bg-stone-950">
                              {w.name}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={leaveWorkspace}
                        className="w-full font-mono uppercase tracking-widest text-[10px] py-2 border border-stone-800 text-stone-500 hover:text-red-400 hover:border-red-900"
                      >
                        Leave this shared inventory
                      </button>
                    </div>
                  )}

                  {(inventoryView === "yours" || sharedWorkspaces.length > 0) && (
                  <button
                    onClick={() => { setScanResult(null); setShowScanner(true); }}
                    className="w-full font-mono uppercase tracking-widest text-sm py-3 bg-stone-100 text-stone-900 hover:bg-amber-200 transition-colors"
                  >
                    📷 Scan QR Code
                  </button>
                  )}

                  {(inventoryView === "yours" || sharedWorkspaces.length > 0) && (<>

                  <section>
                    <div className="flex items-center justify-between mb-3">
                      <label className="font-mono text-[11px] tracking-[0.25em]" style={{color: "#C5A046"}}>
                        SORT BY
                      </label>
                      <span className="font-mono text-[10px] text-stone-600">
                        {inventory.length} item{inventory.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value)}
                      className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                    >
                      <option value="addedAt" className="bg-stone-950">Date Added (newest)</option>
                      <option value="packed" className="bg-stone-950">Packed Date (newest)</option>
                      <option value="useBy" className="bg-stone-950">Use By (soonest)</option>
                      <option value="meat" className="bg-stone-950">Protein (A–Z)</option>
                      <option value="cut" className="bg-stone-950">Cut (A–Z)</option>
                    </select>
                  </section>

                  {sortedInventory.length === 0 ? (
                    <div className="border border-dashed border-stone-800 p-6 text-center">
                      <p className="font-mono text-[11px] text-stone-600 leading-relaxed">
                        No items yet. Click <span className="text-stone-300">+ Add to Inventory</span> on the Label tab, or print a label to log it here.
                      </p>
                    </div>
                  ) : (
                    <ul className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                      {sortedInventory.map((it) => {
                        const isEditing = editingId === it.id;
                        return (
                          <li
                            key={it.id}
                            className={`border p-3 transition-colors ${
                              isEditing
                                ? "border-stone-500 bg-stone-950"
                                : it.checked
                                ? "border-stone-900 bg-stone-950/50"
                                : "border-stone-800 hover:border-stone-700"
                            }`}
                          >
                            {isEditing ? (
                              <div className="space-y-2.5">
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">PROTEIN</label>
                                    <select
                                      value={editDraft.meatKey}
                                      onChange={(e) => updateDraft("meatKey", e.target.value)}
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none"
                                    >
                                      {Object.entries(meats).map(([key, m]) => (
                                        <option key={key} value={key} className="bg-stone-950">
                                          {m.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">{cutTerm(editDraft.meatKey)}</label>
                                    <input
                                      type="text"
                                      value={editDraft.cut}
                                      onChange={(e) => updateDraft("cut", e.target.value)}
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">PACKED</label>
                                    <input
                                      type="date"
                                      value={editDraft.packed}
                                      onChange={(e) => updateDraft("packed", e.target.value)}
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">USE BY</label>
                                    <input
                                      type="date"
                                      value={editDraft.useBy}
                                      onChange={(e) => updateDraft("useBy", e.target.value)}
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">WEIGHT</label>
                                    <input
                                      type="text"
                                      value={editDraft.weight}
                                      onChange={(e) => updateDraft("weight", e.target.value)}
                                      placeholder="—"
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">UNITS</label>
                                    <input
                                      type="text"
                                      value={editDraft.units || ""}
                                      onChange={(e) => updateDraft("units", e.target.value)}
                                      placeholder="—"
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                  <div>
                                    <label className="font-mono text-[9px] tracking-[0.2em] text-stone-500 block mb-1">LOT №</label>
                                    <input
                                      type="text"
                                      value={editDraft.lot}
                                      onChange={(e) => updateDraft("lot", e.target.value)}
                                      className="w-full bg-transparent border border-stone-700 px-2 py-1.5 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none"
                                    />
                                  </div>
                                </div>
                                <div className="grid grid-cols-3 gap-2 pt-1">
                                  <button
                                    onClick={saveEditItem}
                                    className="font-mono uppercase tracking-widest text-[10px] py-2 bg-stone-100 text-stone-900 hover:bg-amber-200 transition-colors"
                                  >
                                    Update
                                  </button>
                                  <button
                                    onClick={cancelEditItem}
                                    className="font-mono uppercase tracking-widest text-[10px] py-2 border border-stone-600 text-stone-200 hover:bg-stone-900"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    onClick={() => {
                                      if (confirm("Delete this inventory item?")) removeInventoryItem(it.id);
                                    }}
                                    className="font-mono uppercase tracking-widest text-[10px] py-2 border border-red-900 text-red-400 hover:bg-red-950"
                                  >
                                    Delete
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-start gap-3">
                                <input
                                  type="checkbox"
                                  checked={it.checked}
                                  onChange={() => toggleInventoryItem(it.id)}
                                  className="mt-1 w-4 h-4 cursor-pointer accent-stone-300"
                                />
                                <div
                                  className={`flex-1 min-w-0 ${
                                    it.checked ? "line-through text-stone-600" : "text-stone-200"
                                  }`}
                                >
                                  <div className="flex items-baseline gap-2 flex-wrap">
                                    <span className="font-mono uppercase tracking-widest text-xs">
                                      {it.meat}
                                    </span>
                                    <span className={`font-mono text-xs ${it.checked ? "text-stone-600" : "text-stone-400"}`}>
                                      {it.cut}
                                    </span>
                                  </div>
                                  <div className={`font-mono text-[10px] mt-1.5 ${it.checked ? "text-stone-700" : "text-stone-500"}`}>
                                    Packed {fmtDate(it.packed)} · Use by {fmtDate(it.useBy)}
                                  </div>
                                  <div className={`font-mono text-[10px] mt-0.5 ${it.checked ? "text-stone-700" : "text-stone-500"}`}>
                                    {it.weight ? `${it.weight}${it.units ? ` / ${it.units} u` : ""} · ` : it.units ? `${it.units} units · ` : ""}Lot {it.lot}
                                  </div>
                                </div>
                                <div className="flex flex-col gap-1">
                                  <button
                                    onClick={() => startEditItem(it)}
                                    className="font-mono uppercase tracking-widest text-[9px] px-2 py-1 border border-stone-700 text-stone-300 hover:border-stone-400 hover:text-stone-100"
                                    title="Edit"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    onClick={() => printInventoryItem(it)}
                                    className="font-mono uppercase tracking-widest text-[9px] px-2 py-1 border border-stone-700 text-stone-300 hover:border-stone-400 hover:text-stone-100"
                                    title="Print this label"
                                  >
                                    Print
                                  </button>
                                  <button
                                    onClick={() => removeInventoryItem(it.id)}
                                    className="font-mono text-stone-700 hover:text-red-400 text-sm leading-none"
                                    title="Remove"
                                  >
                                    ✕
                                  </button>
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {inventory.some((it) => it.checked) && (
                    <button
                      onClick={clearCheckedInventory}
                      className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-800 text-stone-400 hover:text-stone-100 hover:border-stone-600"
                    >
                      Clear checked items
                    </button>
                  )}

                  </>)}
                </>
              )}

              {section === "brand" && (
                <>
                  <button
                    type="button"
                    onClick={() => { setOnboardingStep(0); setShowOnboarding(true); }}
                    className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-700 text-stone-300 hover:border-stone-400 hover:text-stone-100 transition-colors"
                  >
                    ↻ Take the setup tour
                  </button>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "logo" ? null : "logo")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>LOGO</span>
                      <span>{openCustomizeSection === "logo" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "logo" && (<>
                    <div className="border border-stone-700 p-4 bg-stone-950">
                      {brand.logo ? (
                        <div className="space-y-3">
                          <div className="bg-stone-100 p-3 flex items-center justify-center min-h-[80px]">
                            <img src={brand.logo} alt="logo" className="max-h-16 object-contain" />
                          </div>
                          <div className="flex gap-2">
                            <button
                              onClick={() => fileInputRef.current?.click()}
                              className="flex-1 font-mono uppercase tracking-widest text-xs py-2 border border-stone-600 text-stone-200 hover:border-stone-300"
                            >
                              Replace
                            </button>
                            <button
                              onClick={() => setBrand((b) => ({ ...b, logo: null }))}
                              className="flex-1 font-mono uppercase tracking-widest text-xs py-2 border border-stone-600 text-stone-200 hover:border-red-700 hover:text-red-400"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          onClick={() => fileInputRef.current?.click()}
                          className="w-full py-8 border-2 border-dashed border-stone-700 hover:border-stone-500 text-stone-400 hover:text-stone-200 font-mono uppercase tracking-widest text-xs"
                        >
                          + Upload logo (PNG/SVG/JPG)
                        </button>
                      )}
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleLogoUpload}
                        className="hidden"
                      />
                    </div>
                    </>)}
                  </section>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "name" ? null : "name")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>BUSINESS NAME</span>
                      <span>{openCustomizeSection === "name" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "name" && (<>
                    <input
                      type="text"
                      value={brand.businessName}
                      onChange={(e) => setBrand((b) => ({ ...b, businessName: e.target.value.toUpperCase() }))}
                      placeholder="YOUR FARM CO."
                      maxLength={32}
                      className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono tracking-widest text-stone-100 focus:border-stone-400 outline-none"
                    />
                    </>)}
                  </section>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "tagline" ? null : "tagline")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>TAGLINE & EST. YR</span>
                      <span>{openCustomizeSection === "tagline" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "tagline" && (
                      <div className="grid grid-cols-[1fr_100px] gap-3">
                        <div>
                          <input
                            type="text"
                            value={brand.tagline}
                            onChange={(e) => setBrand((b) => ({ ...b, tagline: e.target.value.toUpperCase() }))}
                            placeholder="KEEP FROZEN"
                            maxLength={20}
                            className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono tracking-widest text-stone-100 focus:border-stone-400 outline-none"
                          />
                        </div>
                        <div>
                          <input
                            type="text"
                            value={brand.estYear}
                            onChange={(e) => setBrand((b) => ({ ...b, estYear: e.target.value }))}
                            placeholder="1947"
                            maxLength={4}
                            className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </section>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "cuts" ? null : "cuts")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>{cutsManagerProtein === "FISH" ? "DEFAULT SPECIES" : "DEFAULT CUT SELECTIONS"}</span>
                      <span>{openCustomizeSection === "cuts" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "cuts" && (<>
                    <div className="flex flex-wrap gap-1 mb-3">
                      {Object.entries(meats).map(([k, m]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setCutsManagerProtein(k)}
                          className={`pill font-mono uppercase tracking-widest text-[10px] py-2 px-3 border transition-colors flex-1 min-w-0 ${
                            cutsManagerProtein === k
                              ? "border-stone-300 text-stone-100 bg-stone-900"
                              : "border-stone-700 text-stone-400 hover:border-stone-500"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    {cutsManagerProtein === "FISH" && (
                      <div className="grid grid-cols-2 gap-1 mb-3">
                        {[
                          { id: "saltwater", label: "Saltwater" },
                          { id: "freshwater", label: "Freshwater" },
                        ].map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setFishSubtab(t.id)}
                            className={`font-mono uppercase tracking-widest text-[10px] py-2 border transition-colors ${
                              fishSubtab === t.id
                                ? "border-stone-300 text-stone-100 bg-stone-900"
                                : "border-stone-800 text-stone-500 hover:border-stone-600"
                            }`}
                          >
                            {t.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="border border-stone-800 p-3 space-y-3">
                      <div className="flex flex-wrap gap-1.5 min-h-[2rem] max-h-[40vh] overflow-y-auto">
                        {(() => {
                          const all = allKnownCuts(cutsManagerProtein, brand.customCuts);
                          const fishWaterMap = normalizeCutsConfig("FISH", brand.customCuts?.FISH).waterMap || {};
                          const fishCatOf = (name) => fishWaterMap[name] || FISH_WATER_OF[name] || "saltwater";
                          const filtered = cutsManagerProtein === "FISH"
                            ? all.filter((c) => fishCatOf(c) === fishSubtab)
                            : all;
                          if (filtered.length === 0) {
                            return (
                              <span className="font-mono text-[10px] text-stone-600">
                                No {cutTerm(cutsManagerProtein, true).toLowerCase()}. Add one below.
                              </span>
                            );
                          }
                          return filtered.map((c) => {
                            const enabled = isCutEnabled(cutsManagerProtein, c, brand.customCuts);
                            const isCustom = isCutCustom(cutsManagerProtein, c, brand.customCuts);
                            return (
                              <span
                                key={c}
                                className={`font-mono text-xs px-2 py-1 border flex items-center gap-1.5 transition-colors ${
                                  enabled
                                    ? "border-stone-300 text-stone-100 bg-stone-900"
                                    : "border-stone-800 text-stone-600"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleCutEnabled(cutsManagerProtein, c)}
                                  className="leading-none"
                                  title={enabled ? `Hide ${c}` : `Show ${c}`}
                                >
                                  {c}
                                </button>
                                {isCustom && (
                                  <button
                                    type="button"
                                    onClick={() => removeCustomCut(cutsManagerProtein, c)}
                                    className="text-stone-500 hover:text-red-400 leading-none no-underline"
                                    title={`Delete custom entry ${c}`}
                                  >
                                    ×
                                  </button>
                                )}
                              </span>
                            );
                          });
                        })()}
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newCutInput}
                          onChange={(e) => setNewCutInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addCustomCut(cutsManagerProtein, newCutInput);
                              setNewCutInput("");
                            }
                          }}
                          placeholder={`Add a ${cutTerm(cutsManagerProtein).toLowerCase()}…`}
                          className="flex-1 bg-transparent border border-stone-700 px-3 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            addCustomCut(cutsManagerProtein, newCutInput);
                            setNewCutInput("");
                          }}
                          className="font-mono uppercase tracking-widest text-[10px] px-3 border border-stone-600 text-stone-200 hover:border-stone-300"
                        >
                          + Add
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-3 pt-1 border-t border-stone-800">
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => bulkSetCuts(cutsManagerProtein, true)}
                            className="font-mono uppercase tracking-widest text-[10px] text-stone-400 hover:text-stone-100"
                          >
                            ✓ Enable all
                          </button>
                          <span className="text-stone-700">·</span>
                          <button
                            type="button"
                            onClick={() => bulkSetCuts(cutsManagerProtein, false)}
                            className="font-mono uppercase tracking-widest text-[10px] text-stone-400 hover:text-stone-100"
                          >
                            ✕ Disable all
                          </button>
                        </div>
                        {cutsConfigDirty(cutsManagerProtein) && (
                          <button
                            type="button"
                            onClick={() => resetProteinCuts(cutsManagerProtein)}
                            className="font-mono uppercase tracking-widest text-[10px] text-stone-500 hover:text-stone-300"
                          >
                            ↺ Clear
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="font-mono text-[10px] text-stone-600 leading-relaxed mt-2">
                      Everything starts off. Click a chip to enable it for the Label tab picker. Off entries are dimmed. The × on a chip deletes a custom-added entry permanently. Enable/Disable all applies to the current sub-tab when on Fish.
                    </p>
                    </>)}
                  </section>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "proteins" ? null : "proteins")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>+ PROTEINS</span>
                      <span>{openCustomizeSection === "proteins" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "proteins" && (<>
                    <div className="border border-stone-800 p-3 space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {(brand.customProteins || []).length === 0 ? (
                          <span className="font-mono text-[10px] text-stone-600">No custom proteins yet. Built-ins (Beef, Pork, Lamb, Chicken, Fish) are always available.</span>
                        ) : (
                          (brand.customProteins || []).map((p) => (
                            <span
                              key={p.key}
                              className="font-mono text-xs px-2 py-1 border border-stone-700 text-stone-200 flex items-center gap-1.5"
                            >
                              {p.label} <span className="text-stone-500">· {p.code}</span>
                              <button
                                type="button"
                                onClick={() => removeCustomProtein(p.key)}
                                className="text-stone-500 hover:text-red-400 leading-none"
                                title={`Remove ${p.label}`}
                              >
                                ×
                              </button>
                            </span>
                          ))
                        )}
                      </div>
                      <div className="grid grid-cols-[1fr_70px_auto] gap-2">
                        <input
                          type="text"
                          value={newProteinInput}
                          onChange={(e) => setNewProteinInput(e.target.value)}
                          placeholder="Protein name (e.g. Duck)"
                          className="bg-transparent border border-stone-700 px-3 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                        />
                        <input
                          type="text"
                          value={newProteinCode}
                          onChange={(e) => setNewProteinCode(e.target.value.toUpperCase())}
                          placeholder="LOT"
                          maxLength={4}
                          className="bg-transparent border border-stone-700 px-2 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none text-center"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            addCustomProtein(newProteinInput, newProteinCode);
                            setNewProteinInput("");
                            setNewProteinCode("");
                          }}
                          className="font-mono uppercase tracking-widest text-[10px] px-3 border border-stone-600 text-stone-200 hover:border-stone-300"
                        >
                          + Add
                        </button>
                      </div>
                    </div>
                    <p className="font-mono text-[10px] text-stone-600 leading-relaxed mt-2">
                      Add proteins beyond the built-ins (e.g. Duck, Goat). New proteins start with no cuts — you'll add them below per protein.
                    </p>
                    </>)}
                  </section>

                  <section>
                    <button
                      type="button"
                      onClick={() => setOpenCustomizeSection(openCustomizeSection === "shelflife" ? null : "shelflife")}
                      className="w-full flex items-center justify-between font-mono text-[11px] tracking-[0.25em] mb-3"
                      style={{color: "#C5A046"}}
                    >
                      <span>DEFAULT SHELF LIFE</span>
                      <span>{openCustomizeSection === "shelflife" ? "−" : "+"}</span>
                    </button>
                    {openCustomizeSection === "shelflife" && (<>
                    <div className="border border-stone-800 p-3 space-y-2">
                      {Object.entries(meats).map(([k, m]) => (
                        <div key={k} className="grid grid-cols-[1fr_70px_auto] items-center gap-2">
                          <span className="font-mono text-xs text-stone-200">{m.label}</span>
                          <input
                            type="number"
                            min="1"
                            max="60"
                            value={getProteinShelfLifeMonths(k)}
                            onChange={(e) => setProteinShelfLifeMonths(k, e.target.value)}
                            className="bg-transparent border border-stone-700 px-2 py-1 font-mono text-xs text-stone-100 focus:border-stone-400 outline-none text-center"
                          />
                          <span className="font-mono text-[10px] text-stone-500">months</span>
                        </div>
                      ))}
                    </div>
                    <p className="font-mono text-[10px] text-stone-600 leading-relaxed mt-2">
                      Months from packed date until use-by. Default: 12 months for meat, 6 for fish. Used to auto-fill the use-by date when you pick a protein on the Label tab.
                    </p>
                    </>)}
                  </section>

                  <button
                    onClick={saveBrand}
                    className={`w-full font-mono uppercase tracking-widest text-sm py-3.5 transition-colors ${
                      saved
                        ? "bg-emerald-700 text-stone-50"
                        : "bg-stone-100 text-stone-900 hover:bg-amber-200"
                    }`}
                  >
                    {saved ? "✓ Saved" : "Save Changes"}
                  </button>

                  <button
                    onClick={resetBrand}
                    className="w-full font-mono uppercase tracking-widest text-xs py-2.5 border border-stone-800 text-stone-500 hover:text-red-400 hover:border-red-900"
                  >
                    Reset all branding
                  </button>

                  <p className="font-mono text-[11px] text-stone-600 leading-relaxed">
                    Changes save automatically as you type. Click Save Changes to confirm.
                  </p>
                </>
              )}

              {section === "print" && (
                <>
                  <section>
                    <label className="font-mono text-[11px] tracking-[0.25em] block mb-3" style={{color: "#C5A046"}}>
                      LABEL SIZE
                    </label>
                    <div className="space-y-2">
                      {Object.entries(SIZES).map(([key, s]) => {
                        const active = key === size;
                        return (
                          <button
                            key={key}
                            onClick={() => setSize(key)}
                            className={`w-full text-left p-3 border flex items-center justify-between ${
                              active
                                ? "bg-stone-100 text-stone-900 border-stone-100"
                                : "bg-transparent text-stone-300 border-stone-700 hover:border-stone-400"
                            }`}
                          >
                            <div>
                              <div className="font-mono uppercase tracking-widest text-sm">{s.name}</div>
                              <div className={`font-mono text-[10px] mt-0.5 ${active ? "text-stone-600" : "text-stone-500"}`}>
                                {s.desc}
                              </div>
                            </div>
                            {active && <span className="text-xs">●</span>}
                          </button>
                        );
                      })}
                    </div>
                  </section>

                  <section className="border border-stone-800 p-4 space-y-3">
                    <div className="font-mono uppercase tracking-widest text-xs text-stone-200">Print tips</div>
                    <ul className="font-mono text-[11px] text-stone-400 space-y-2 leading-relaxed">
                      <li>→ In print dialog, set paper size to <span className="text-stone-200">{sz.name}</span> or "Custom"</li>
                      <li>→ Disable "Headers & footers" and set margins to <span className="text-stone-200">None</span></li>
                      <li>→ Scale: <span className="text-stone-200">100%</span> (don't fit-to-page)</li>
                      <li>→ For freezer storage &gt; 6 weeks, use thermal transfer + polypropylene labels</li>
                    </ul>
                  </section>

                  <button
                    onClick={savePrint}
                    className={`w-full font-mono uppercase tracking-widest text-sm py-3.5 transition-colors ${
                      savedPrint
                        ? "bg-emerald-700 text-stone-50"
                        : "bg-stone-100 text-stone-900 hover:bg-amber-200"
                    }`}
                  >
                    {savedPrint ? "✓ Saved" : "Save Changes"}
                  </button>

                  <button
                    onClick={() => setShowPrinters(true)}
                    className="w-full font-mono uppercase tracking-widest text-xs py-3 border border-stone-600 text-stone-200 hover:bg-stone-900"
                  >
                    See printer recommendations →
                  </button>

                  <button
                    onClick={handlePrint}
                    className="w-full font-mono uppercase tracking-widest text-sm py-3.5 text-stone-900 hover:opacity-90 transition-opacity"
                    style={{ background: "#C5A046" }}
                  >
                    Print label now
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Label Preview */}
          <div className={`print-area flex items-start justify-center ${(section === "inventory" || section === "print") ? "screen-hide-preview" : ""}`}>
            <div className="relative w-full" style={{ maxWidth: sz.w }}>
              <div className="no-print mb-3 flex items-center justify-between gap-3">
                <div className="font-mono text-[10px] tracking-[0.3em] flex items-center gap-2" style={{ color: "#C5A046" }}>
                  ◆ PREVIEW · {sz.name}
                </div>
                <button
                  onClick={handlePrint}
                  className="font-mono uppercase tracking-widest text-xs text-stone-900 px-4 py-2 hover:opacity-90 transition-opacity"
                  style={{ background: "#C5A046" }}
                >
                  Print Label
                </button>
              </div>

              <div
                className={`label-card paper relative stamp-border ${sz.classes} flex flex-col`}
                style={{ color: "#1a1816", padding: isCompact ? "16px" : "28px" }}
              >
                {/* Top header — logo or text */}
                <div className={`flex items-center justify-between ${isCompact ? "pb-1" : "pb-1"}`} style={{ borderBottom: `1px solid ${labelAccent}` }}>
                  <span className={`font-mono tracking-[0.3em] ${isCompact ? "text-[8px]" : "text-[10px]"}`}>
                    EST. {brand.estYear}
                  </span>
                  <span className={`font-mono tracking-[0.3em] ${isCompact ? "text-[8px]" : "text-[10px]"}`}>
                    {brand.tagline}
                  </span>
                </div>

                {/* Logo — centered at top */}
                <div className={`flex justify-center items-center ${isCompact ? "mt-2 mb-2" : "mt-3 mb-3"}`}>
                  {brand.logo ? (
                    <img
                      src={brand.logo}
                      alt="brand"
                      style={{
                        maxHeight: isCompact ? 120 : 180,
                        maxWidth: "88%",
                        objectFit: "contain",
                      }}
                    />
                  ) : (
                    <div className={`font-display leading-tight text-center ${isCompact ? "text-lg" : "text-2xl"}`}>
                      {brand.businessName}
                    </div>
                  )}
                </div>

                {/* Meat type — large, centered */}
                <AutoFitText
                  text={meat.label.toUpperCase()}
                  maxSize={isCompact ? 84 : 120}
                  minSize={isCompact ? 36 : 48}
                  className="font-display text-center leading-[0.95]"
                  style={{
                    color: labelAccent,
                    letterSpacing: "0.005em",
                  }}
                />

                {/* Ornament divider after meat name */}
                <div className={`flex items-center justify-center gap-3 ${isCompact ? "mt-2" : "mt-3"}`} style={{ color: labelAccent }}>
                  <div className="flex-1 h-px" style={{ background: labelAccent }} />
                  <span className={isCompact ? "text-[8px]" : "text-[10px]"}>◆</span>
                  <div className="flex-1 h-px" style={{ background: labelAccent }} />
                </div>

                {/* Protein silhouette */}
                <div className={`flex justify-center items-center ${isCompact ? "my-2" : "my-3"}`}>
                  <ProteinSilhouette kind={meatKey} height={isCompact ? 72 : 96} />
                </div>

                {/* Cut hero */}
                <div className={`text-center ${isCompact ? "py-1" : "py-2"}`}>
                  <div className={`font-mono tracking-[0.3em] text-stone-600 mb-2 ${isCompact ? "text-[8px]" : "text-[10px]"}`}>
                    — {cutTerm(meatKey)} —
                  </div>
                  <AutoFitText
                    text={cut.toUpperCase()}
                    maxSize={isCompact ? 48 : 68}
                    minSize={isCompact ? 22 : 30}
                    className="font-display leading-[0.95]"
                    style={{ letterSpacing: "0.005em" }}
                  />
                </div>

                {/* Ornament divider before dates */}
                <div className={`flex items-center justify-center gap-3 ${isCompact ? "mt-2 mb-2" : "mt-3 mb-3"}`} style={{ color: labelAccent }}>
                  <div className="flex-1 h-px" style={{ background: labelAccent }} />
                  <span className={isCompact ? "text-[8px]" : "text-[10px]"}>◆</span>
                  <div className="flex-1 h-px" style={{ background: labelAccent }} />
                </div>

                {/* Stacked dates — full width on both sizes */}
                <div className={`space-y-2`}>
                  <div
                    className={`${isCompact ? "px-3 py-2" : "px-4 py-2.5"}`}
                    style={{ border: `1px solid ${labelAccent}` }}
                  >
                    <div className={`font-mono tracking-[0.25em] text-stone-600 ${isCompact ? "text-[9px]" : "text-[10px]"}`}>
                      PACKED
                    </div>
                    <div className={`font-mono font-bold tracking-wider mt-0.5 ${isCompact ? "text-[18px]" : "text-[22px]"}`}>
                      {fmtDate(packedDate)}
                    </div>
                  </div>
                  <div
                    className={`text-stone-50 ${isCompact ? "px-3 py-2" : "px-4 py-2.5"}`}
                    style={{ background: "#1a1816" }}
                  >
                    <div className={`font-mono tracking-[0.25em] opacity-60 ${isCompact ? "text-[9px]" : "text-[10px]"}`}>
                      USE BY
                    </div>
                    <div className={`font-mono font-bold tracking-wider mt-0.5 ${isCompact ? "text-[18px]" : "text-[22px]"}`}>
                      {fmtDate(useByDate)}
                    </div>
                  </div>
                </div>

                {/* Footer details */}
                <div className={`mt-auto ${isCompact ? "pt-2" : "pt-4"}`}>
                  <div className={`grid grid-cols-[1fr_auto_1fr] items-end ${isCompact ? "gap-2" : "gap-3"}`}>
                    <div>
                      <div className={`font-mono font-semibold ${isCompact ? "text-[10px]" : "text-sm"} border-b border-stone-900 pb-1 min-h-[1.4em]`}>
                        {(weight || units) ? `${weight || "—"}${units ? ` / ${units}` : ""}` : " "}
                      </div>
                      <div className={`font-mono tracking-[0.25em] text-stone-600 mt-1 ${isCompact ? "text-[7px]" : "text-[9px]"}`}>
                        WEIGHT / UNITS
                      </div>
                    </div>
                    <div className="bg-white flex justify-center self-end" style={{ padding: 2 }}>
                      <QRCodeSVG value={labelScanUrl} size={isCompact ? 84 : 120} level="M" />
                    </div>
                    <div className="text-right">
                      <div className={`font-mono font-semibold ${isCompact ? "text-[10px]" : "text-sm"} border-b border-stone-900 pb-1 min-h-[1.4em]`}>
                        {lotDisplay}
                      </div>
                      <div className={`font-mono tracking-[0.25em] text-stone-600 mt-1 ${isCompact ? "text-[7px]" : "text-[9px]"}`}>
                        LOT №
                      </div>
                    </div>
                  </div>
                </div>

                {/* Corner marks */}
                <div className="absolute top-2 left-2 w-3 h-3 border-l-2 border-t-2 border-stone-900" />
                <div className="absolute top-2 right-2 w-3 h-3 border-r-2 border-t-2 border-stone-900" />
                <div className="absolute bottom-2 left-2 w-3 h-3 border-l-2 border-b-2 border-stone-900" />
                <div className="absolute bottom-2 right-2 w-3 h-3 border-r-2 border-b-2 border-stone-900" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Onboarding Wizard */}
      {showOnboarding && (
        <div
          className="no-print fixed inset-0 z-[60] flex items-center justify-center p-4 md:p-8"
          style={{ background: "rgba(0,0,0,0.92)" }}
        >
          <div className="bg-stone-950 border border-stone-700 max-w-2xl w-full max-h-[92vh] overflow-y-auto">
            <div className="border-b border-stone-800 px-5 py-4 flex items-center justify-between">
              <div>
                <div className="font-mono text-[10px] tracking-[0.3em] text-stone-500">
                  STEP {onboardingStep + 1} OF 6
                </div>
                <h2 className="font-display text-xl text-stone-100 mt-0.5">Set up your label</h2>
              </div>
              <button
                onClick={dismissOnboarding}
                className="font-mono uppercase tracking-widest text-[10px] text-stone-500 hover:text-stone-200 px-3 py-2 border border-stone-800 hover:border-stone-600"
              >
                Set up later
              </button>
            </div>

            <div className="h-1 bg-stone-900">
              <div
                className="h-1 bg-stone-100 transition-all"
                style={{ width: `${((onboardingStep + 1) / 6) * 100}%` }}
              />
            </div>

            <div className="p-6 space-y-5">
              {onboardingStep === 0 && (
                <div className="space-y-4">
                  <h3 className="font-display text-2xl text-stone-100">Welcome 👋</h3>
                  <p className="font-mono text-sm text-stone-300 leading-relaxed">
                    A few quick steps and your label studio is ready. We'll set up your business info, your logo, and which cuts/species you carry. You can always change these later in the <span className="text-stone-100">Customize</span> tab.
                  </p>
                  <ul className="font-mono text-xs text-stone-400 space-y-1.5 pl-4">
                    <li>① Business name + tagline + est. year</li>
                    <li>② Upload a logo</li>
                    <li>③ Add any custom proteins you carry (Duck, Bison, Goat…)</li>
                    <li>④ Enable the cuts/species you carry per protein</li>
                  </ul>
                </div>
              )}

              {onboardingStep === 1 && (
                <div className="space-y-4">
                  <h3 className="font-display text-xl text-stone-100">Business Info</h3>
                  <div className="space-y-3">
                    <div>
                      <label className="font-mono text-[11px] tracking-[0.25em] text-stone-500 block mb-2">BUSINESS NAME</label>
                      <input
                        type="text"
                        value={brand.businessName}
                        onChange={(e) => setBrand((b) => ({ ...b, businessName: e.target.value.toUpperCase() }))}
                        placeholder="VAN REIN FARMS"
                        className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono tracking-widest text-stone-100 focus:border-stone-400 outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-[1fr_120px] gap-3">
                      <div>
                        <label className="font-mono text-[11px] tracking-[0.25em] text-stone-500 block mb-2">TAGLINE</label>
                        <input
                          type="text"
                          value={brand.tagline}
                          onChange={(e) => setBrand((b) => ({ ...b, tagline: e.target.value.toUpperCase() }))}
                          placeholder="KEEP FROZEN"
                          className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono tracking-widest text-stone-100 focus:border-stone-400 outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-mono text-[11px] tracking-[0.25em] text-stone-500 block mb-2">EST. YR</label>
                        <input
                          type="text"
                          value={brand.estYear}
                          onChange={(e) => setBrand((b) => ({ ...b, estYear: e.target.value }))}
                          maxLength={4}
                          className="w-full bg-transparent border border-stone-700 px-3 py-2.5 font-mono text-sm text-stone-100 focus:border-stone-400 outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {onboardingStep === 2 && (
                <div className="space-y-4">
                  <h3 className="font-display text-xl text-stone-100">Logo</h3>
                  <p className="font-mono text-xs text-stone-400">
                    PNG / SVG / JPG. Will be resized to fit. Skip if you'll add it later.
                  </p>
                  <div className="border border-stone-700 p-4 bg-stone-950">
                    {brand.logo ? (
                      <div className="space-y-3">
                        <div className="bg-stone-100 p-3 flex items-center justify-center min-h-[100px]">
                          <img src={brand.logo} alt="logo" className="max-h-24 object-contain" />
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => fileInputRef.current?.click()}
                            className="flex-1 font-mono uppercase tracking-widest text-xs py-2 border border-stone-600 text-stone-200 hover:border-stone-300"
                          >
                            Replace
                          </button>
                          <button
                            onClick={() => setBrand((b) => ({ ...b, logo: null }))}
                            className="flex-1 font-mono uppercase tracking-widest text-xs py-2 border border-stone-600 text-stone-200 hover:border-red-700 hover:text-red-400"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full py-10 border-2 border-dashed border-stone-700 hover:border-stone-500 text-stone-400 hover:text-stone-200 font-mono uppercase tracking-widest text-xs"
                      >
                        + Upload logo (PNG/SVG/JPG)
                      </button>
                    )}
                  </div>
                </div>
              )}

              {onboardingStep === 3 && (
                <div className="space-y-4">
                  <h3 className="font-display text-xl text-stone-100">Proteins</h3>
                  <p className="font-mono text-xs text-stone-400 leading-relaxed">
                    The five built-ins (Beef, Pork, Lamb, Chicken, Fish) are always available. You're <span className="text-stone-200">not limited to these</span> — add anything else you carry: Duck, Goat, Bison, Venison, Rabbit, Quail, Ostrich, Elk, anything. Each custom protein gets its own pill, lot prefix, and starts with no cuts (you'll add cuts in the next step).
                  </p>
                  <div className="border border-stone-800 p-3 space-y-3">
                    <div>
                      <div className="font-mono text-[10px] tracking-[0.25em] text-stone-500 mb-2">CURRENT PROTEINS</div>
                      <div className="flex flex-wrap gap-1.5">
                        {Object.values(MEATS).map((m) => (
                          <span key={m.label} className="font-mono text-xs px-2 py-1 border border-stone-700 text-stone-300">
                            {m.label} <span className="text-stone-500">· {m.code}</span>
                          </span>
                        ))}
                        {(brand.customProteins || []).map((p) => (
                          <span
                            key={p.key}
                            className="font-mono text-xs px-2 py-1 border border-stone-500 text-stone-100 flex items-center gap-1.5"
                          >
                            {p.label} <span className="text-stone-400">· {p.code}</span>
                            <button
                              type="button"
                              onClick={() => removeCustomProtein(p.key)}
                              className="text-stone-500 hover:text-red-400 leading-none"
                              title={`Remove ${p.label}`}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] tracking-[0.25em] text-stone-500 mb-2">+ ADD A PROTEIN</div>
                      <div className="grid grid-cols-[1fr_70px_auto] gap-2">
                        <input
                          type="text"
                          value={newProteinInput}
                          onChange={(e) => setNewProteinInput(e.target.value)}
                          placeholder="e.g. Duck, Bison, Goat"
                          className="bg-transparent border border-stone-700 px-3 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                        />
                        <input
                          type="text"
                          value={newProteinCode}
                          onChange={(e) => setNewProteinCode(e.target.value.toUpperCase())}
                          placeholder="LOT"
                          maxLength={4}
                          className="bg-transparent border border-stone-700 px-2 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none text-center"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            addCustomProtein(newProteinInput, newProteinCode);
                            setNewProteinInput("");
                            setNewProteinCode("");
                          }}
                          className="font-mono uppercase tracking-widest text-[10px] px-3 border border-stone-600 text-stone-200 hover:border-stone-300"
                        >
                          + Add
                        </button>
                      </div>
                      <p className="font-mono text-[9px] text-stone-600 leading-relaxed mt-1.5">
                        Lot prefix is the 2-4 letter code that prefixes lot numbers on labels (e.g. DK-260507).
                      </p>
                    </div>
                  </div>
                  <p className="font-mono text-[10px] text-stone-500 leading-relaxed">
                    No proteins to add right now? Skip to the next step. You can add more anytime in <span className="text-stone-200">Customize</span>.
                  </p>
                </div>
              )}

              {onboardingStep === 4 && (
                <div className="space-y-4">
                  <h3 className="font-display text-xl text-stone-100">Cuts & Species</h3>
                  <p className="font-mono text-xs text-stone-400 leading-relaxed">
                    Pick a protein, then click the chips you carry to enable them. Use <span className="text-stone-200">Enable all</span> to turn them all on if it's faster. You can also add custom entries.
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(meats).map(([k, m]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setCutsManagerProtein(k)}
                        className={`font-mono uppercase tracking-widest text-[10px] py-2 px-3 border flex-1 min-w-0 ${
                          cutsManagerProtein === k
                            ? "border-stone-300 text-stone-100 bg-stone-900"
                            : "border-stone-700 text-stone-400 hover:border-stone-500"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {cutsManagerProtein === "FISH" && (
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { id: "saltwater", label: "Saltwater" },
                        { id: "freshwater", label: "Freshwater" },
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setFishSubtab(t.id)}
                          className={`font-mono uppercase tracking-widest text-[10px] py-2 border ${
                            fishSubtab === t.id
                              ? "border-stone-300 text-stone-100 bg-stone-900"
                              : "border-stone-800 text-stone-500 hover:border-stone-600"
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="border border-stone-800 p-3 max-h-[40vh] overflow-y-auto">
                    <div className="flex flex-wrap gap-1.5">
                      {(() => {
                        const all = allKnownCuts(cutsManagerProtein, brand.customCuts);
                        const fishWaterMap = normalizeCutsConfig("FISH", brand.customCuts?.FISH).waterMap || {};
                        const fishCatOf = (n) => fishWaterMap[n] || FISH_WATER_OF[n] || "saltwater";
                        const filtered = cutsManagerProtein === "FISH"
                          ? all.filter((c) => fishCatOf(c) === fishSubtab)
                          : all;
                        if (filtered.length === 0) {
                          return <span className="font-mono text-[10px] text-stone-600">No entries yet. Add a custom one below.</span>;
                        }
                        return filtered.map((c) => {
                          const enabled = isCutEnabled(cutsManagerProtein, c, brand.customCuts);
                          return (
                            <button
                              key={c}
                              type="button"
                              onClick={() => toggleCutEnabled(cutsManagerProtein, c)}
                              className={`font-mono text-xs px-2 py-1 border ${
                                enabled
                                  ? "border-stone-300 text-stone-100 bg-stone-900"
                                  : "border-stone-800 text-stone-600"
                              }`}
                            >
                              {c}
                            </button>
                          );
                        });
                      })()}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => bulkSetCuts(cutsManagerProtein, true)}
                      className="font-mono uppercase tracking-widest text-[10px] px-3 py-2 border border-stone-700 text-stone-300 hover:border-stone-400"
                    >
                      ✓ Enable all
                    </button>
                    <button
                      type="button"
                      onClick={() => bulkSetCuts(cutsManagerProtein, false)}
                      className="font-mono uppercase tracking-widest text-[10px] px-3 py-2 border border-stone-700 text-stone-300 hover:border-stone-400"
                    >
                      ✕ Disable all
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newCutInput}
                      onChange={(e) => setNewCutInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addCustomCut(cutsManagerProtein, newCutInput);
                          setNewCutInput("");
                        }
                      }}
                      placeholder={`Add a ${cutTerm(cutsManagerProtein).toLowerCase()}…`}
                      className="flex-1 bg-transparent border border-stone-700 px-3 py-2 font-mono text-xs text-stone-100 placeholder:text-stone-600 focus:border-stone-400 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        addCustomCut(cutsManagerProtein, newCutInput);
                        setNewCutInput("");
                      }}
                      className="font-mono uppercase tracking-widest text-[10px] px-3 border border-stone-600 text-stone-200 hover:border-stone-300"
                    >
                      + Add
                    </button>
                  </div>
                </div>
              )}

              {onboardingStep === 5 && (
                <div className="space-y-4 text-center py-6">
                  <div className="font-display text-3xl text-stone-100">All set ✓</div>
                  <p className="font-mono text-sm text-stone-300">
                    Your workspace is ready. Head to the <span className="text-stone-100">Label</span> tab to make your first label.
                  </p>
                  <p className="font-mono text-[11px] text-stone-500">
                    Need to change anything later? It's all in <span className="text-stone-300">Customize</span>.
                  </p>
                </div>
              )}
            </div>

            <div className="border-t border-stone-800 px-5 py-4 flex items-center justify-between gap-3">
              <button
                onClick={() => setOnboardingStep((s) => Math.max(0, s - 1))}
                disabled={onboardingStep === 0}
                className="font-mono uppercase tracking-widest text-xs px-4 py-2.5 border border-stone-700 text-stone-300 hover:border-stone-500 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                ← Back
              </button>
              {onboardingStep < 5 ? (
                <button
                  onClick={() => setOnboardingStep((s) => s + 1)}
                  className="font-mono uppercase tracking-widest text-sm px-6 py-2.5 bg-stone-100 text-stone-900 hover:bg-amber-200"
                >
                  {onboardingStep === 0 ? "Get started →" : "Next →"}
                </button>
              ) : (
                <button
                  onClick={dismissOnboarding}
                  className="font-mono uppercase tracking-widest text-sm px-6 py-2.5 bg-emerald-700 text-stone-50 hover:bg-emerald-600"
                >
                  Finish ✓
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Scanner Modal */}
      {showScanner && (
        <ScannerModal
          onClose={() => { setShowScanner(false); setScanResult(null); }}
          onScan={handleScanResult}
          scanResult={scanResult}
          inventory={inventory}
          matchScanToInventory={matchScanToInventory}
          onCheckOut={checkOutMatched}
          onClearResult={() => setScanResult(null)}
        />
      )}

      {/* Printer Guide Modal */}
      {showPrinters && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8"
          style={{ background: "rgba(0,0,0,0.85)" }}
          onClick={() => setShowPrinters(false)}
        >
          <div
            className="bg-stone-950 border border-stone-700 max-w-3xl w-full max-h-[90vh] overflow-y-auto scroll-section"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-stone-950 border-b border-stone-800 px-6 py-5 flex items-center justify-between">
              <div>
                <div className="font-mono text-[10px] tracking-[0.3em] text-stone-500">PROCUREMENT GUIDE</div>
                <h2 className="font-display text-2xl text-stone-100 mt-0.5">Compatible Printers</h2>
              </div>
              <button
                onClick={() => setShowPrinters(false)}
                className="w-9 h-9 border border-stone-700 text-stone-300 hover:border-stone-400 font-mono"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-6">
              <div className="border-l-2 border-amber-600 pl-4 py-1">
                <div className="font-mono uppercase tracking-widest text-xs text-amber-400 mb-1">
                  Critical: Direct Thermal vs Thermal Transfer
                </div>
                <p className="font-mono text-xs text-stone-300 leading-relaxed">
                  Direct thermal labels fade in deep freezers within ~6 weeks. For meat going into long-term freezer storage, choose a printer that supports <span className="text-stone-100">thermal transfer</span> (uses a ribbon) and pair it with polypropylene or polyester freezer-grade labels. For fridge storage or fast turnover, direct thermal is fine and cheaper.
                </p>
              </div>

              <div className="grid md:grid-cols-2 gap-4">
                {PRINTERS.map((p) => (
                  <div key={p.name} className="border border-stone-800 p-5 hover:border-stone-600 transition-colors">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <div className="font-display text-lg text-stone-100 leading-tight">{p.name}</div>
                        <div className="font-mono text-xs text-stone-500 mt-1">{p.price}</div>
                      </div>
                      <span
                        className="font-mono uppercase tracking-widest text-[10px] px-2 py-1 text-stone-100"
                        style={{ background: p.badgeColor }}
                      >
                        {p.badge}
                      </span>
                    </div>
                    <div className="space-y-2.5 text-xs">
                      <div>
                        <div className="font-mono uppercase tracking-widest text-[10px] text-stone-500 mb-1">Best for</div>
                        <div className="text-stone-200">{p.bestFor}</div>
                      </div>
                      <div>
                        <div className="font-mono uppercase tracking-widest text-[10px] text-stone-500 mb-1">Method</div>
                        <div className="font-mono text-stone-300">{p.method}</div>
                      </div>
                      <div>
                        <div className="font-mono uppercase tracking-widest text-[10px] text-emerald-500 mb-1">Pros</div>
                        <div className="text-stone-300 leading-relaxed">{p.pros}</div>
                      </div>
                      <div>
                        <div className="font-mono uppercase tracking-widest text-[10px] text-red-500 mb-1">Watch out</div>
                        <div className="text-stone-400 leading-relaxed">{p.cons}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="border-t border-stone-800 pt-5 space-y-3">
                <div className="font-mono uppercase tracking-widest text-sm text-stone-100">How printing works</div>
                <p className="font-mono text-xs text-stone-400 leading-relaxed">
                  All four printers expose themselves to your OS as standard printers. Click <span className="text-stone-200">Print Label</span> in this app, your browser opens the print dialog, you select the thermal printer, set paper size to match (4×6 or 2×4), set margins to None, scale to 100% — and it prints. Bluetooth models also support phone printing via their companion apps if you'd rather skip the desktop.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
