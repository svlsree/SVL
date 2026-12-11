import fs from "node:fs";

const MANIFEST = JSON.parse(fs.readFileSync("G:/SVL/js/catalog-images.json", "utf8"));

const DIVISIONS_META = [
  {
    index: 1,
    code: "01",
    slug: "agricultural",
    title: "Agricultural & Farm Equipment",
    tagline: "Precision Soil-to-Harvest Mechanization",
    accent: "#22C55E",
    introText:
      "End-to-end mechanized farming fleets engineered for land preparation, high-precision seeding, crop protection drones, harvesting, dairy automation, and post-harvest grain conditioning.",
    defaultUnit: "Unit",
    defaultStandards: ["ISO Certified", "Pre-Shipment Field QC", "Export Ready"],
    freightNote: "Ro-Ro / 20ft-40ft Containerized Loading & PTO Compatibility Verification"
  },
  {
    index: 2,
    code: "02",
    slug: "construction",
    title: "Construction & Mining Equipment",
    tagline: "Heavy Earthmoving, Paving & Quarry Fleet",
    accent: "#F4B323",
    introText:
      "Site-tested earthmoving, piling, concrete batching, asphalt paving, all-terrain lifting cranes, dumpers, and quarry crushing fleets engineered for infrastructure and mining corridors.",
    defaultUnit: "Unit",
    defaultStandards: ["ISO 9001", "CE / Heavy Duty", "Hydraulic Tested"],
    freightNote: "Flat-Rack Breakbulk / Ro-Ro Vessel Charter & Undercarriage Inspection"
  },
  {
    index: 3,
    code: "03",
    slug: "industrial",
    title: "Industrial & Manufacturing Equipment",
    tagline: "Automation, Thermal Plants & Process Systems",
    accent: "#20B8F0",
    introText:
      "Turnkey manufacturing machinery spanning screw & centrifugal air compressors, industrial boilers & thermal heaters, conveyor systems, chemical metering pumps, and automated plant lines.",
    defaultUnit: "System",
    defaultStandards: ["ASME / ISO", "50Hz / 60Hz Ready", "FAT Tested"],
    freightNote: "Factory Acceptance Testing (FAT) & Crated Container Dispatch"
  },
  {
    index: 4,
    code: "04",
    slug: "food-processing",
    title: "Food Processing & Packaging Machinery",
    tagline: "Sanitary SS-316 Lines & Automated Packaging",
    accent: "#38BDF8",
    introText:
      "Hygienic stainless-steel food processing equipment, auger powder dosing systems, rotary capping & labeling lines, foil container presses, shrink wrappers, and protective packaging machinery.",
    defaultUnit: "Machine",
    defaultStandards: ["Food Grade SS-304/316", "CE Compliant", "GMP Ready"],
    freightNote: "Sanitary Weld Verification & Synchronized Packaging Line Commissioning"
  },
  {
    index: 5,
    code: "05",
    slug: "printing-machinery",
    title: "Printing Machinery & Equipment",
    tagline: "Rotogravure, Tube Print & Post-Press Converting",
    accent: "#EC4899",
    introText:
      "Commercial printing systems including foil/sachet rotogravure presses, cosmetic & pharma tube decorators, automatic ink dispensing & viscosity control, label slitter-rewinders, and CAD tooling units.",
    defaultUnit: "Machine",
    defaultStandards: ["CE Certified", "Precision Register", "Color Calibrated"],
    freightNote: "Dehumidified Export Crating & Cylinder Web-Tension Verification"
  },
  {
    index: 6,
    code: "06",
    slug: "medical-cleaning",
    title: "Medical & Cleaning Equipment",
    tagline: "Clinical Diagnostics, OR Systems & Industrial Descaling",
    accent: "#14B8A6",
    introText:
      "Hospital clinical systems and heavy industrial cleaning units covering anaesthesia workstations, diagnostic chemistry/visual field analyzers, DEXA densitometers, and high-pressure boiler tube descalers.",
    defaultUnit: "Unit",
    defaultStandards: ["ISO 13485", "CE Medical / Industrial", "Calibrated"],
    freightNote: "Anti-Shock Foam Crating with Calibration Certificate & Spare Probe Kits"
  },
  {
    index: 7,
    code: "07",
    slug: "recycling-waste",
    title: "Recycling & Waste Management Equipment",
    tagline: "Circular Resource Recovery, Biogas & Shredding",
    accent: "#10B981",
    introText:
      "Turnkey circular economy systems covering biomass/agricultural shredders, anaerobic biogas digesters, biomedical waste autoclaves, commercial organic food waste composters (OWCs), and e-waste lines.",
    defaultUnit: "Plant / Unit",
    defaultStandards: ["PCB / Emission Ready", "Hardened D2 Cutters", "Continuous Duty"],
    freightNote: "Feedstock Throughput Trial & Modular Skid/Container Shipment"
  },
  {
    index: 8,
    code: "08",
    slug: "commercial-vehicles",
    title: "Automobiles & Commercial Vehicles",
    tagline: "Utility Fleets, Logistics Vans & Specialized Transport",
    accent: "#EF4444",
    introText:
      "Commercial cargo, insulated reefer trucks, city electric & CNG transit buses, ambulances & mobile medical clinics, airport ground-support equipment, and industrial ATVs/UTVs.",
    defaultUnit: "Vehicle",
    defaultStandards: ["Emission Verified", "RHD / LHD Spec", "Ro-Ro Export"],
    freightNote: "VIN & Upfitting Check, Reefer Insulation & Direct Port Ro-Ro Freight"
  },
  {
    index: 9,
    code: "09",
    slug: "power-tools",
    title: "Hardware, Power Tools & Equipments",
    tagline: "Workshop Fabrication, Lifting & Precision Power Tools",
    accent: "#F97316",
    introText:
      "Industrial power tools, alloy lifting chain blocks, alternators & starter motors, angle grinders, benchtop drill presses, belt sanders, joiners, and contractor workshop hardware.",
    defaultUnit: "Piece / Set",
    defaultStandards: ["Proof-Load Tested", "110V / 230V Options", "Heavy Alloy"],
    freightNote: "Bulk Workshop Tool-Crib Kitting & Export Palletized Dispatch"
  },
  {
    index: 10,
    code: "10",
    slug: "components-parts",
    title: "Components, Accessories & Spare Parts",
    tagline: "Drivetrain, Braking, Electrical & OEM Replacement Units",
    accent: "#3B82F6",
    introText:
      "Guaranteed OEM & aftermarket mechanical subassemblies including batteries & wiring harnesses, air brake calipers & discs, heavy clutches & flywheels, differential axles, and drive shafts.",
    defaultUnit: "Piece / Assembly",
    defaultStandards: ["OEM Cross-Referenced", "Tolerance QC", "24/7 Air Spares"],
    freightNote: "Emergency Air-Freight & Consolidated Spare-Parts Container Fulfillment"
  }
];

function inferSpecsAndDescription(div, prodName) {
  const n = prodName.toLowerCase();
  const baseClass =
    n.includes("automatic") || n.includes("cnc") || n.includes("servo") || n.includes("plc")
      ? "Automated / PLC-Controlled"
      : n.includes("mini") || n.includes("portable") || n.includes("hand")
        ? "Compact / Field-Portable"
        : n.includes("heavy") || n.includes("plant") || n.includes("line") || n.includes("crane") || n.includes("truck")
          ? "Heavy-Duty Industrial Grade"
          : "Commercial Production Duty";

  let powerDrive = "Standard Industrial Drive / Config on Request";
  if (n.includes("electric") || n.includes("battery") || n.includes("e-") || n.includes("uv") || n.includes("laser")) {
    powerDrive = "220V–440V AC / Electric Drive (50/60Hz Options)";
  } else if (n.includes("hydraulic") || n.includes("crane") || n.includes("excavator") || n.includes("loader")) {
    powerDrive = "High-Pressure Hydraulic & Diesel Prime Mover";
  } else if (n.includes("tractor") || n.includes("plough") || n.includes("baler") || n.includes("harvester") || n.includes("sprayer") || n.includes("cultivator")) {
    powerDrive = "Tractor PTO / Diesel Engine / Field Mounted";
  } else if (n.includes("bus") || n.includes("truck") || n.includes("van") || n.includes("ambulance")) {
    powerDrive = "Commercial Diesel / CNG / Electric Fleet Drivetrain";
  } else if (n.includes("pneumatic") || n.includes("compressor")) {
    powerDrive = "Electric / Pneumatic Air Supply System";
  } else if (div.slug === "components-parts") {
    powerDrive = "OEM Spec Direct-Fit Subassembly";
  } else if (div.slug === "food-processing") {
    powerDrive = "230V / 415V 3-Phase AC (SS-304/316 Contact)";
  } else if (div.slug === "medical-cleaning") {
    powerDrive = "110V–240V Clean Regulated Supply / High-Pressure Unit";
  }

  let application = `${div.title} Operations`;
  if (n.includes("filler") || n.includes("filling") || n.includes("capping") || n.includes("labell") || n.includes("pack") || n.includes("wrap")) {
    application = "Automated Production, Bottling & Packaging Lines";
  } else if (n.includes("crane") || n.includes("paver") || n.includes("asphalt") || n.includes("concrete") || n.includes("drilling")) {
    application = "Civil Infrastructure, Highway Paving & Quarry Sites";
  } else if (n.includes("sprayer") || n.includes("seeder") || n.includes("milking") || n.includes("drone") || n.includes("harvester")) {
    application = "Commercial Farming, Crop Care & Post-Harvest Handling";
  } else if (n.includes("shredder") || n.includes("biogas") || n.includes("composter") || n.includes("recycl")) {
    application = "Waste Recovery, Material Reduction & Resource Recycling";
  } else if (n.includes("brake") || n.includes("clutch") || n.includes("axle") || n.includes("shaft") || n.includes("harness")) {
    application = "Fleet Overhaul, Heavy Drivetrain Maintenance & OEM Spares";
  }

  const specs = [
    { label: "Equipment / Service Line", value: div.title },
    { label: "Configuration Class", value: baseClass },
    { label: "Drive / Power Architecture", value: powerDrive },
    { label: "Primary Application", value: application },
    { label: "Quality & Inspection", value: `${div.defaultStandards.join(" • ")}` },
    { label: "Pricing & Supply Mode", value: "Price on Request (EXW / FOB / CIF / Road)" }
  ];

  const description = `${prodName} supplied under SVL Machines' ${div.title} category (${div.tagline}). Engineered for continuous commercial deployment in ${application.toLowerCase()}, each unit undergoes pre-shipment quality verification and capacity configuration matching buyer voltage, throughput, and port requirements. Request a tailored quotation for exact technical sheets, capacity variants, and current factory dispatch pricing.`;

  return {
    unit: div.defaultUnit,
    specs,
    description,
    standards: div.defaultStandards
  };
}

const categories = DIVISIONS_META.map((div) => {
  const rawItems = MANIFEST[div.slug] || [];
  const usedIds = new Set();

  const models = rawItems.map((item, idx) => {
    let cleanId = (item.id || `${div.slug}-${idx + 1}`).toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    if (usedIds.has(cleanId)) cleanId = `${cleanId}-${idx + 1}`;
    usedIds.add(cleanId);

    const { unit, specs, description, standards } = inferSpecsAndDescription(div, item.name);

    return {
      id: cleanId,
      name: item.name,
      price: "Price on Request",
      unit,
      numericPrice: null,
      priceTier: "Custom Industrial Quotation",
      videoCode: null,
      mainImage: item.images[0] || "",
      galleryImages: item.images,
      specs,
      description,
      standards
    };
  });

  return {
    index: div.index,
    code: div.code,
    slug: div.slug,
    title: div.title,
    shortName: div.title.split("&")[0].trim(),
    tagline: div.tagline,
    accent: div.accent,
    introText: div.introText,
    metaDescription: div.introText,
    freightNote: div.freightNote,
    fallbackHeroImage: models[0]?.mainImage || "",
    models
  };
});

const COMPANY = {
  brandName: "SVL Machines",
  legalName: "SVL Machines",
  tagline: "Global Industrial Machinery, Equipment Supply & OEM Engineering",
  established: "2010",
  gstRegDate: "05-09-2018",
  gstin: "29AXDPP3892P1ZH",
  iec: "AXDPP3892P",
  legalStatus: "Proprietorship",
  proprietor: "Kashinath Dhulappa Patil",
  employees: "Up to 10 People",
  turnover: "₹40 Lakh – ₹1.5 Crore",
  natureOfBusiness: "Wholesale Trader, Exporter & Service Provider across 10 Industrial Machinery Product Categories",
  phone: "07942550642",
  mobile: "+91 8618548652",
  email: "sales@svlmachines.com",
  addressBidar: "Shop No. 6, CMC No. 17-4-121/12, Beside DCC Bank, Gumpa Ring Road Corner, Bidar – 585403, Karnataka, India",
  officeMention: "Bidar (Registered Facility) & Pune, Maharashtra (Operations Hub)",
  bankers: ["Bank of Baroda", "Canara Bank"],
  paymentModes: ["Bank Transfer", "Online", "Cheque", "DD", "Cash"],
  shipmentModes: ["By Road (PAN-India)", "Ro-Ro & Containerized Ocean/Air Export (IEC AXDPP3892P)"],
  trustBadges: ["TrustSEAL Verified", "Payment Protected", "10 Product Categories • 823+ Models"],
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
    "In order to offer our clients a dependable gamut of machinery across 10 specialized product categories, SVL Machines maintains authentic alliances with verified domestic and export equipment manufacturers selected on metallurgy, track record, strict inspection, and competitive pricing.",
  aboutNarrative:
    "Established since 2010, SVL Machines supplies certified machinery across 10 product categories—Agricultural & Farm Equipment, Construction & Mining, Industrial Manufacturing, Food & Packaging, Printing, Medical & Cleaning, Recycling & Waste Recovery, Commercial Vehicles, Power Tools, and OEM Components & Spare Parts."
};

// Keep real parsed reviews intact if slv-catalog.js previously had REVIEWS
let existingReviews = [];
try {
  const prev = fs.readFileSync("G:/SVL/js/slv-catalog.js", "utf8");
  const m = prev.match(/export const REVIEWS = (\[[\s\S]*?\n\]);/);
  if (m) existingReviews = JSON.parse(m[1]);
} catch {
  existingReviews = [];
}

const VIDEOS = [
  {
    id: "vid-hv-1000a",
    title: "Agricultural & Crop Protection Mechanization Fleet Overview",
    catSlug: "agricultural",
    prodId: categories[0].models[0]?.id || "",
    videoCode: "rsfnftyl27c",
    price: "Price on Request"
  },
  {
    id: "vid-servo-utm",
    title: "Construction & Industrial Automated Production Lines",
    catSlug: "construction",
    prodId: categories[1].models[0]?.id || "",
    videoCode: "mK4UpQ84URY",
    price: "Price on Request"
  },
  {
    id: "vid-mech-utm",
    title: "Food Processing, Printing & Recycling Equipment Systems",
    catSlug: "food-processing",
    prodId: categories[3].models[0]?.id || "",
    videoCode: "g7cCwGdhs1Y",
    price: "Price on Request"
  }
];

const jsOutput = `// Auto-generated 10-Division / 823-Product Catalog from assets/products/ + catalog-images.json
// Generated by scripts/build-10div-catalog.mjs

export const COMPANY = ${JSON.stringify(COMPANY, null, 2)};

export const CATEGORIES = ${JSON.stringify(categories, null, 2)};

export const REVIEWS = ${JSON.stringify(existingReviews, null, 2)};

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

fs.writeFileSync("G:/SVL/js/slv-catalog.js", jsOutput, "utf8");

console.log(JSON.stringify({
  divisionsCount: categories.length,
  totalProducts: categories.reduce((a, c) => a + c.models.length, 0),
  totalImages: categories.reduce((a, c) => a + c.models.reduce((x, m) => x + m.galleryImages.length, 0), 0),
  reviewsCount: existingReviews.length
}, null, 2));
