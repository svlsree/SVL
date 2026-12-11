import fs from "node:fs";
import path from "node:path";

const REF_ROOT = "G:/SVL/slvmachines-reference";
const DEST_IMG_DIR = "G:/SVL/assets/slv-images";
const OUT_CATALOG_JS = "G:/SVL/js/slv-catalog.js";

fs.mkdirSync(DEST_IMG_DIR, { recursive: true });

const rawCatalog = JSON.parse(fs.readFileSync(`${REF_ROOT}/data/consolidated-catalog.json`, "utf8"));
const testimonialText = fs.readFileSync(`${REF_ROOT}/text/testimonial.txt`, "utf8");
const profileText = fs.readFileSync(`${REF_ROOT}/text/profile.txt`, "utf8");

const ACCENTS = [
  "#20B8F0", "#F4B323", "#22C55E", "#38BDF8", "#A78BFA", "#FB923C",
  "#14B8A6", "#60A5FA", "#F59E0B", "#EC4899", "#06B6D4", "#84CC16",
  "#F97316", "#3B82F6", "#10B981", "#8B5CF6", "#0EA5E9", "#EAB308",
  "#FBBF24", "#2DD4BF", "#6366F1", "#38BDF8"
];

function copyImage(relSrcPath) {
  if (!relSrcPath || relSrcPath.includes("n_image1")) return null;
  const absSrc = path.join(REF_ROOT, relSrcPath);
  if (!fs.existsSync(absSrc)) return null;
  const isGallery = relSrcPath.includes("/gallery/");
  const fileName = (isGallery ? "gal-" : "") + path.basename(relSrcPath);
  const destAbs = path.join(DEST_IMG_DIR, fileName);
  if (!fs.existsSync(destAbs)) {
    fs.copyFileSync(absSrc, destAbs);
  }
  return `assets/slv-images/${fileName}`;
}

function getFallbackProductImage(catSlug, prodName) {
  const n = `${catSlug} ${prodName}`.toLowerCase();
  if (n.includes("xrf") || n.includes("gold")) {
    return "assets/images/xrf-pmi-machine-500x500-868721cc.jpg";
  }
  if (n.includes("equotip") || n.includes("time 5100") || n.includes("insize")) {
    return "assets/images/dynamic-hardness-tester-500x500-23f7519e.jpeg";
  }
  if (n.includes("portable") && n.includes("hardness")) {
    return "assets/images/sonodur-3-ultrasonic-leeb-hardness-tester-500x500-86f5e318.jpg";
  }
  if (n.includes("metal hardness") || n.includes("uci")) {
    return "assets/images/mic10-uci-hardness-tester-500x500-cd914d63.jpg";
  }
  return "assets/images/metal-hardness-tester-500x500-c6ff9967.jpg";
}

function parseNumericPrice(priceStr) {
  if (!priceStr) return null;
  const digits = priceStr.replace(/[^0-9.]/g, "");
  const val = parseFloat(digits);
  return Number.isFinite(val) ? val : null;
}

function getPriceTier(numPrice) {
  if (!numPrice) return "Custom Engineering Quotation";
  if (numPrice >= 500000) return "Heavy Capital & Analytical System";
  if (numPrice >= 150000) return "Industrial Laboratory Equipment";
  if (numPrice >= 50000) return "Precision Benchtop / Portable Unit";
  return "Standard Accessory / Reference Unit";
}

function extractStandards(text) {
  if (!text) return [];
  const matches = text.match(/\b(?:ASTM[-\s]?[A-Z0-9-]+|IS[-\s]?[0-9]{3,5}(?:-[0-9]{4})?|BS[-\s]?[0-9]{2,4}(?:\s*Part[-\s]?[IVX0-9]+)?|ISO[-\s]?[0-9]{3,5}|CE)\b/gi);
  if (!matches) return [];
  return Array.from(new Set(matches.map((s) => s.replace(/\s+/g, " ").toUpperCase()))).slice(0, 6);
}

function buildTagline(slug, title) {
  const map = {
    "testing-machine": "Micro Vickers, Rockwell, Torsion, Tensile & Fatigue Systems",
    "hardness-testers": "Ultrasonic, Leeb, Brinell, Rockwell & Diamond Indenters",
    "testing-machine-service": "UTM, Impact & Testing Machine Diagnostics and Support",
    "optical-emission-spectrometer": "PMI Elemental Analysis & Metal Composition Spectrometers",
    "impact-testing-machine": "ASTM Charpy, Pendulum & Motorised Impact Testers",
    "universal-testing-machine": "Spring, Mechanical UTM & Torsion Characterization",
    "material-testing-equipment": "Combined Vickers-Brinell & Portable Hardness Solutions",
    "universal-and-mechanical-testing-machines": "Heavy-Duty Tensile & Compressive Frame Machines",
    "electronic-extensometer": "Precision Strain Extensometer Calibration Services",
    "hardness-tester-file-sets": "Ultrasonic Contact Impedance (UCI) Field Testers",
    "emission-type-spectrometer": "Optical Emission Spectroscopy for Alloy Verification",
    "laboratory-microscopes": "High-Clarity Olympus Metallurgical Microscopes",
    "profile-projectors": "Precision Optical Profile & Dimensional Inspection",
    "tensile-testing-machine": "Motorized & Digital Tensile Load Testing Assemblies",
    "tensile-tester": "Quality Control Tensile Strength Instrumentation",
    "computerised-universal-testing-machine": "Closed-Loop Servo Computerized UTM Workstations",
    "stereo-zoom-microscope": "3D Stereo Zoom Inspection for Industrial Labs",
    "olympus-stereo-microscope": "Ergonomic Olympus Lab Stereo Microscopy",
    "gold-testing-machine": "Non-Destructive Precious Metal XRF Purity Analyzers",
    "video-measuring-machine": "CNC / Optical Non-Contact Video Metrology",
    "analytical-instruments": "FTIR Molecular Spectroscopy & Analytical Systems",
    "new-items": "Latest Additions in OES & Industrial Testing"
  };
  return map[slug] || `${title} — Certified Industrial Supply`;
}

let copiedCount = 0;
const categories = rawCatalog.map((cat, cIdx) => {
  const usedIds = new Set();
  const models = cat.products.map((p, pIdx) => {
    let prodId = (p.id || `item-${pIdx + 1}`).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    if (usedIds.has(prodId)) {
      prodId = `${prodId}-${pIdx + 1}`;
    }
    usedIds.add(prodId);

    const mainImage =
      copyImage(p.mainImageLocal) ||
      copyImage(getFallbackProductImage(cat.slug, p.name)) ||
      "assets/slv-images/metal-hardness-tester-500x500-c6ff9967.jpg";
    if (mainImage) copiedCount++;

    const galleryImages = [];
    if (mainImage) galleryImages.push(mainImage);
    for (const g of p.galleryLocalPaths || []) {
      const copied = copyImage(g.localPath);
      if (copied && !galleryImages.includes(copied)) {
        galleryImages.push(copied);
        copiedCount++;
      }
    }

    const numericPrice = parseNumericPrice(p.price);
    const standards = extractStandards(`${p.description || ""} ${(p.specs || []).map((s) => `${s.label} ${s.value}`).join(" ")}`);

    return {
      id: prodId,
      name: p.name,
      price: p.price || "Price on Request",
      unit: p.unit || "Unit",
      numericPrice,
      priceTier: getPriceTier(numericPrice),
      videoCode: p.videoCode || null,
      mainImage: galleryImages[0] || "",
      galleryImages,
      specs: p.specs || [],
      description: p.description || `${p.name} supplied and quality-verified by Shri Laxmi Venkateshwar Enterprises across industrial & laboratory applications.`,
      standards
    };
  });

  const cleanTitle = cat.categoryTitle === "gold testing machine" ? "Gold Testing Machine (XRF)" : cat.categoryTitle;

  return {
    index: cIdx + 1,
    code: String(cIdx + 1).padStart(2, "0"),
    slug: cat.slug,
    title: cleanTitle,
    shortName: cleanTitle.length > 26 ? `${cleanTitle.slice(0, 24)}…` : cleanTitle,
    tagline: buildTagline(cat.slug, cleanTitle),
    accent: ACCENTS[cIdx % ACCENTS.length],
    introText: cat.introText || "",
    metaDescription: cat.metaDescription || "",
    fallbackHeroImage: models[0]?.mainImage || "",
    models
  };
});

// Parse reviews cleanly from testimonial.txt
const reviewLines = testimonialText.split(/\r?\n/).map((l) => l.trim());
const REVIEWS = [];
for (let i = 0; i < reviewLines.length; i++) {
  const line = reviewLines[i];
  // Match date like 09-September-26 or 21-February-22
  if (/^\d{2}-[A-Za-z]+-\d{2}$/.test(line)) {
    const date = line;
    const author = reviewLines[i - 3] && reviewLines[i - 3].length === 1 ? reviewLines[i - 2] : reviewLines[i - 2] || "Verified Buyer";
    const location = reviewLines[i - 1] && reviewLines[i - 1] !== "★★★★★" ? reviewLines[i - 1] : "India";
    let cleanAuthor = author;
    let cleanLoc = location;
    if (reviewLines[i - 1] === "★★★★★" && reviewLines[i - 2] === "★★★★★") {
      cleanAuthor = reviewLines[i - 4] || "Verified Buyer";
      cleanLoc = reviewLines[i - 3] || "India";
      if (!cleanLoc.includes(",") && reviewLines[i - 3]?.length > 1) {
        cleanLoc = reviewLines[i - 3];
      }
    }
    let product = "";
    const tags = [];
    let sellerReply = "";
    for (let j = i + 1; j < Math.min(reviewLines.length, i + 10); j++) {
      const next = reviewLines[j];
      if (/^\d{2}-[A-Za-z]+-\d{2}$/.test(next) || next === "Product Videos") break;
      if (next === "Product Name :" && reviewLines[j + 1]) {
        product = reviewLines[j + 1];
      } else if (["Response", "Quality", "Delivery"].includes(next)) {
        tags.push(next);
      } else if (next.startsWith("Response from Seller")) {
        sellerReply = reviewLines[j + 2] || reviewLines[j + 1] || "";
      }
    }
    // Refine cleanAuthor / cleanLoc for entries where Product Name appeared earlier or single-line reviewer
    if (/^\d/.test(cleanAuthor) || cleanAuthor.includes("★")) cleanAuthor = "Industrial Buyer";
    REVIEWS.push({
      id: REVIEWS.length + 1,
      author: cleanAuthor,
      location: cleanLoc.includes("★") ? "India" : cleanLoc,
      date,
      rating: 5,
      product: product || "Testing Machinery",
      tags: tags.length ? tags : ["Quality", "Verified Buyer"],
      sellerReply
    });
  }
}

const COMPANY = {
  brandName: "SLV Machines",
  legalName: "Shri Laxmi Venkateshwar Enterprises",
  tagline: "Precision Material Testing, Hardness, Spectroscopy & Optical Metrology",
  established: "2010",
  gstRegDate: "05-09-2018",
  gstin: "29AXDPP3892P1ZH",
  iec: "AXDPP3892P",
  legalStatus: "Proprietorship",
  proprietor: "Kashinath Dhulappa Patil",
  employees: "Up to 10 People",
  turnover: "₹40 Lakh – ₹1.5 Crore",
  natureOfBusiness: "Wholesale Trader, Exporter & Service Provider (Additional: Retail Business)",
  phone: "07942550642",
  mobile: "+91 8618548652",
  email: "sales@svlmachines.com",
  addressBidar: "Shop No. 6, CMC No. 17-4-121/12, Beside DCC Bank, Gumpa Ring Road Corner, Bidar – 585403, Karnataka, India",
  officeMention: "Bidar (Registered Facility) & Pune, Maharashtra (Main Operations Office)",
  bankers: ["Bank of Baroda", "Canara Bank"],
  paymentModes: ["Bank Transfer", "Online", "Cheque", "DD", "Cash"],
  shipmentModes: ["By Road (Domestic PAN-India)", "Air / Sea Export (IEC AXDPP3892P)"],
  trustBadges: ["TrustSEAL Verified", "Payment Protected", "85% Inquiry Response Rate"],
  ratingSummary: {
    score: "3.8",
    outOf: "5",
    totalReviews: 19,
    distribution: [
      { stars: 5, pct: 53 },
      { stars: 4, pct: 10 },
      { stars: 3, pct: 5 },
      { stars: 2, pct: 0 },
      { stars: 1, pct: 32 }
    ],
    satisfaction: { response: 83, quality: 100, delivery: 100 }
  },
  vendorStatement:
    "In order to offer our clients the utmost quality range of products, we maintain authentic alliances with reliable precision-machinery manufacturers selected on strict raw-material verification, ISO/ASTM compliance, goodwill, and competitive pricing.",
  aboutNarrative:
    "Incorporated and operating in precision testing instrumentation since 2010, Shri Laxmi Venkateshwar Enterprises (SLV Machines) is a Sole Proprietorship wholesale trader, exporter, and calibration service provider specializing in Testing Machines, Hardness Testers, Optical Emission & XRF Spectrometers, Universal Testing Machines, Laboratory Microscopes, Profile Projectors, and Analytical Instruments."
};

const VIDEOS = [
  {
    id: "vid-hv-1000a",
    title: 'Micro Vickers Hardness Tester (Automatic Turret) Model "HV-1000A"',
    catSlug: "testing-machine",
    prodId: "micro-vickers-hardness-tester-automatic-turret-model-hv-1000-a",
    videoCode: "rsfnftyl27c",
    price: "Rs 3,50,000 / Unit"
  },
  {
    id: "vid-servo-utm",
    title: "Servo Universal Testing Machines",
    catSlug: "testing-machine-service",
    prodId: "servo-universal-testing-machines",
    videoCode: "mK4UpQ84URY",
    price: "Rs 7,00,000 / Piece"
  },
  {
    id: "vid-mech-utm",
    title: "Mechanical Universal Testing Machine",
    catSlug: "universal-testing-machine",
    prodId: "mechanical-universal-testing-machine",
    videoCode: "g7cCwGdhs1Y",
    price: "Rs 3,10,000 / Unit"
  }
];

const jsOutput = `// Auto-generated from slvmachines-reference/data/consolidated-catalog.json via scripts/sync-slv-reference.mjs
// Do not edit manually without updating scripts/sync-slv-reference.mjs

export const COMPANY = ${JSON.stringify(COMPANY, null, 2)};

export const CATEGORIES = ${JSON.stringify(categories, null, 2)};

export const REVIEWS = ${JSON.stringify(REVIEWS, null, 2)};

export const VIDEOS = ${JSON.stringify(VIDEOS, null, 2)};

export function getCategoryBySlug(slug) {
  if (!slug) return CATEGORIES[0];
  const clean = slug.replace(/\\.html?$/i, "").replace(/^\\/+/, "");
  return CATEGORIES.find((c) => c.slug === clean) || CATEGORIES[0];
}

export function getProductByParams(catSlug, prodId) {
  const cat = getCategoryBySlug(catSlug);
  const prod = cat.models.find((m) => m.id === prodId) || cat.models[0];
  return { category: cat, product: prod };
}

export function getAllProductsFlat() {
  const list = [];
  for (const cat of CATEGORIES) {
    for (const m of cat.models) {
      list.push({ category: cat, product: m });
    }
  }
  return list;
}

export function buildProductUrl(catSlug, prodId) {
  return \`product.html?cat=\${encodeURIComponent(catSlug)}&id=\${encodeURIComponent(prodId)}\`;
}

export function buildCategoryUrl(catSlug) {
  return \`category.html?cat=\${encodeURIComponent(catSlug)}\`;
}
`;

fs.writeFileSync(OUT_CATALOG_JS, jsOutput, "utf8");

console.log(JSON.stringify({
  categoriesCount: categories.length,
  totalProducts: categories.reduce((a, c) => a + c.models.length, 0),
  reviewsParsed: REVIEWS.length,
  imagesSyncedCount: fs.readdirSync(DEST_IMG_DIR).length,
  outputJs: OUT_CATALOG_JS
}, null, 2));
