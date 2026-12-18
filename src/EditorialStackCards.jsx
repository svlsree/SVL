import React, { useEffect, useRef, useState } from "react";
import { buildCategoryUrl, buildProductUrl } from "../js/slv-catalog.js";
import { buildAbsoluteProductUrl } from "../js/svl-api.js";
import {
  addSavedQuoteItem,
  initImageProtection,
  lockPageScroll,
  showQuoteSuccessToast,
  unlockPageScroll
} from "../js/shared-shell.js";
import { getLiveCategories, submitQuoteRequest, subscribeStoreChanges } from "../js/svl-store.js";

const DIVISION_META = [
  { slug: "agricultural", title: "Agricultural & Farm Equipment", icon: "fas fa-tractor" },
  { slug: "construction", title: "Construction & Mining Equipment", icon: "fas fa-trowel-bricks" },
  { slug: "industrial", title: "Industrial & Manufacturing Equipment", icon: "fas fa-industry" },
  { slug: "food-processing", title: "Food Processing & Packaging Machinery", icon: "fas fa-gears" },
  { slug: "printing-machinery", title: "Printing Machinery & Equipment", icon: "fas fa-print" },
  { slug: "medical-cleaning", title: "Medical & Cleaning Equipment", icon: "fas fa-square-plus" },
  { slug: "recycling-waste", title: "Recycling & Waste Management Equipment", icon: "fas fa-recycle" },
  { slug: "commercial-vehicles", title: "Automobiles & Commercial Vehicles", icon: "fas fa-truck" },
  { slug: "power-tools", title: "Hardware, Power Tools & Equipments", icon: "fas fa-screwdriver-wrench" },
  { slug: "components-parts", title: "Components, Accessories & Spare Parts", icon: "fas fa-cogs" },
  { slug: "other-equipments", title: "Other Equipments", icon: "fas fa-cubes" }
];

function wrapOffset(offset, halfWidth) {
  if (halfWidth <= 0) return 0;
  let next = offset % halfWidth;
  if (next < 0) next += halfWidth;
  return next;
}

function DivisionMarqueeRow({ cat, meta, isModalOpenRef, onSelectProduct }) {
  const viewportRef = useRef(null);
  const trackRef = useRef(null);
  const offsetRef = useRef(0);
  const isHoveredRef = useRef(false);
  const dragStateRef = useRef({ active: false, startX: 0, startOffset: 0, moved: false });
  const manualPauseUntilRef = useRef(0);

  const models = cat.models || [];
  let items = [];
  if (models.length > 0) {
    const unit = [...models];
    while (unit.length < 6) {
      unit.push(...models);
    }
    items = [...unit, ...unit];
  }

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      const paused =
        isModalOpenRef.current ||
        isHoveredRef.current ||
        dragStateRef.current.active ||
        now < manualPauseUntilRef.current;

      const track = trackRef.current;
      if (!paused && track) {
        const halfWidth = track.scrollWidth / 2;
        if (halfWidth > 0) {
          const speedPxPerSec = 68;
          offsetRef.current = wrapOffset(offsetRef.current + speedPxPerSec * dt, halfWidth);
          track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isModalOpenRef]);

  const shiftByDelta = (deltaPx) => {
    const track = trackRef.current;
    if (!track) return;
    const halfWidth = track.scrollWidth / 2;
    if (halfWidth <= 0) return;
    offsetRef.current = wrapOffset(offsetRef.current + deltaPx, halfWidth);
    track.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
    manualPauseUntilRef.current = performance.now() + 900;
  };

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return undefined;
    const onWheel = (e) => {
      const horizontalIntent = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
      if (!horizontalIntent) return;
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
      shiftByDelta(delta);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, []);

  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startOffset: offsetRef.current,
      moved: false
    };
  };

  const handlePointerMove = (e) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const dx = e.clientX - st.startX;
    if (Math.abs(dx) > 6) {
      st.moved = true;
    }
    if (st.moved && trackRef.current) {
      const halfWidth = trackRef.current.scrollWidth / 2;
      if (halfWidth > 0) {
        offsetRef.current = wrapOffset(st.startOffset - dx, halfWidth);
        trackRef.current.style.transform = `translate3d(${-offsetRef.current}px, 0, 0)`;
      }
    }
  };

  const handlePointerEnd = () => {
    if (dragStateRef.current.moved) {
      manualPauseUntilRef.current = performance.now() + 700;
    }
    dragStateRef.current.active = false;
  };

  const handleCardClick = (model) => {
    if (dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    onSelectProduct({ cat, meta, model });
  };

  return (
    <section className="svl-marquee-band" aria-label={cat.title}>
      <div className="container">
        <div className="svl-marquee-head">
          <div className="svl-marquee-title-wrap">
            <span className="svl-marquee-icon" aria-hidden="true">
              <i className={meta.icon} />
            </span>
            <h2 className="svl-marquee-title">
              <a href={buildCategoryUrl(cat.slug)} style={{ color: "inherit", textDecoration: "none" }}>
                {cat.title}
              </a>
            </h2>
          </div>
        </div>
      </div>

      <div
        ref={viewportRef}
        className="svl-marquee-viewport"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <div ref={trackRef} className="svl-marquee-track">
          {items.map((model, idx) => (
            <button
              type="button"
              key={`${cat.slug}-${model.id}-${idx}`}
              className="svl-marquee-item"
              onMouseEnter={() => {
                isHoveredRef.current = true;
              }}
              onMouseLeave={() => {
                isHoveredRef.current = false;
              }}
              onClick={() => handleCardClick(model)}
            >
              <div className="svl-marquee-img-box">
                <img
                  src={model.mainImage || cat.fallbackHeroImage}
                  alt={model.name}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                />
              </div>
              <span className="svl-marquee-name">{model.name}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function ProductQuickModal({ selection, onClose }) {
  const images =
    selection.model.galleryImages?.length > 0
      ? selection.model.galleryImages
      : [selection.model.mainImage || selection.cat.fallbackHeroImage];
  const [activeImg, setActiveImg] = useState(images[0]);
  const [buyerName, setBuyerName] = useState("");
  const [buyerCompany, setBuyerCompany] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerPhone, setBuyerPhone] = useState("");
  const [buyerDesc, setBuyerDesc] = useState("");
  const [websiteHp, setWebsiteHp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState("");

  useEffect(() => {
    setActiveImg(images[0]);
    setSubmitErr("");
  }, [selection]);

  useEffect(() => {
    lockPageScroll();
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unlockPageScroll();
    };
  }, [onClose]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitErr("");
    try {
      await submitQuoteRequest({
        source: "Homepage Product Quick Modal",
        customerName: buyerName.trim() || "Buyer",
        companyName: buyerCompany.trim(),
        email: buyerEmail.trim(),
        phone: buyerPhone.trim(),
        productId: selection.model.dbId,
        productSlug: selection.model.id,
        productName: selection.model.name,
        productCategory: selection.cat.title,
        productCategorySlug: selection.cat.slug,
        productImage: activeImg || selection.model.mainImage || selection.cat.fallbackHeroImage,
        productUrl: buildAbsoluteProductUrl(selection.cat.slug, selection.model.id),
        message: buyerDesc.trim(),
        website_hp: websiteHp
      });
      addSavedQuoteItem(selection.model.name);
      setBuyerName("");
      setBuyerCompany("");
      setBuyerEmail("");
      setBuyerPhone("");
      setBuyerDesc("");
      showQuoteSuccessToast("Quote request sent.");
    } catch (err) {
      setSubmitErr(err.message || "Failed to send quotation request.");
    } finally {
      setSubmitting(false);
    }
  };

  const productDetailUrl = buildProductUrl(selection.cat.slug, selection.model.id);
  const productDescription = String(selection.model.description || "").trim();

  return (
    <div
      className="svl-quick-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="svl-quick-modal-title"
      data-lenis-prevent=""
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onWheel={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
        }
      }}
      onTouchMove={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
        }
      }}
    >
      <div className="svl-quick-modal-card" data-lenis-prevent="">
        <div className="svl-quick-modal-topbar">
          <span className="svl-quick-modal-kicker">Product Quotation</span>
          <button
            type="button"
            className="svl-quick-modal-close"
            onClick={onClose}
            aria-label="Close product window"
          >
            <i className="fas fa-xmark" />
          </button>
        </div>

        <div className="svl-quick-modal-body">
          {/* Left Column: Product Images, Name, Description & Show More */}
          <div className="svl-quick-product-col">
            <div
              className="svl-quick-modal-media"
              onContextMenu={(e) => e.preventDefault()}
            >
              <img src={activeImg} alt={selection.model.name} draggable={false} />
            </div>

            {images.length > 1 && (
              <div className="svl-quick-modal-thumbs">
                {images.map((src, i) => (
                  <button
                    type="button"
                    key={src + i}
                    className={`svl-quick-thumb-btn ${activeImg === src ? "is-active" : ""}`}
                    onClick={() => setActiveImg(src)}
                    onContextMenu={(e) => e.preventDefault()}
                    aria-label={`View image ${i + 1}`}
                  >
                    <img src={src} alt={`${selection.model.name} ${i + 1}`} draggable={false} />
                  </button>
                ))}
              </div>
            )}

            <span className="svl-quick-modal-cat">{selection.cat.title}</span>

            <h3 id="svl-quick-modal-title" className="svl-quick-modal-title">
              {selection.model.name}
            </h3>

            {productDescription && (
              <p className="svl-quick-modal-desc" data-lenis-prevent="">
                {productDescription}
              </p>
            )}

            <a
              href={productDetailUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="svl-quick-show-more"
            >
              <span>Show More</span>
              <i className="fas fa-arrow-up-right-from-square" aria-hidden="true" />
            </a>
          </div>

          {/* Right Column: Quote Form */}
          <form className="svl-quick-quote-form" onSubmit={handleSubmit}>
            <div className="svl-quick-field">
              <label htmlFor="svl-q-name">Name</label>
              <input
                id="svl-q-name"
                type="text"
                placeholder="Your Full Name"
                value={buyerName}
                onChange={(e) => setBuyerName(e.target.value)}
                required
              />
            </div>

            <div className="svl-quick-field">
              <label htmlFor="svl-q-company">Company (Optional)</label>
              <input
                id="svl-q-company"
                type="text"
                placeholder="Company / Organization"
                value={buyerCompany}
                onChange={(e) => setBuyerCompany(e.target.value)}
              />
            </div>

            <div className="svl-quick-field">
              <label htmlFor="svl-q-email">Email</label>
              <input
                id="svl-q-email"
                type="email"
                placeholder="you@company.com"
                value={buyerEmail}
                onChange={(e) => setBuyerEmail(e.target.value)}
                required
              />
            </div>

            <div className="svl-quick-field">
              <label htmlFor="svl-q-phone">Phone Number</label>
              <input
                id="svl-q-phone"
                type="tel"
                placeholder="+91 00000 00000"
                value={buyerPhone}
                onChange={(e) => setBuyerPhone(e.target.value)}
                required
              />
            </div>

            <div className="svl-quick-field">
              <label htmlFor="svl-q-desc">Description</label>
              <textarea
                id="svl-q-desc"
                rows="3"
                placeholder="Quantity, capacity, or delivery requirements..."
                value={buyerDesc}
                onChange={(e) => setBuyerDesc(e.target.value)}
                required
              />
            </div>

            <input
              type="text"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={websiteHp}
              onChange={(e) => setWebsiteHp(e.target.value)}
              style={{ position: "absolute", left: "-9999px", width: "1px", height: "1px" }}
            />

            <button type="submit" className="svl-quick-quote-submit" disabled={submitting}>
              <i className="fas fa-paper-plane" />
              <span>{submitting ? "Sending..." : "Send Quote"}</span>
            </button>

            {submitErr && (
              <div className="svl-quick-quote-status" role="alert" style={{ color: "#FCA5A5" }}>
                {submitErr}
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}

export function EditorialStackSection() {
  const [liveCats, setLiveCats] = useState(() => getLiveCategories());
  const [selected, setSelected] = useState(null);
  const isModalOpenRef = useRef(false);

  useEffect(() => {
    initImageProtection();
    return subscribeStoreChanges(() => setLiveCats(getLiveCategories()));
  }, []);

  useEffect(() => {
    isModalOpenRef.current = selected !== null;
  }, [selected]);

  return (
    <div className="svl-marquee-stack">
      <div className="container">
        <div className="svl-marquee-section-head">
          <h2>Machinery &amp; Equipment for Every Industry</h2>
          <p className="svl-marquee-section-sub">Explore Our Extensive Product Range</p>
          <p className="svl-marquee-section-tags">
            Agricultural &nbsp;|&nbsp; Construction &nbsp;|&nbsp; Industrial &nbsp;|&nbsp; Commercial &nbsp;|&nbsp; Electrical &nbsp;|&nbsp; Medical &amp; More
          </p>
        </div>
      </div>

      {liveCats
        .filter((cat) => Array.isArray(cat.models) && cat.models.length > 0)
        .map((cat) => {
        const meta = DIVISION_META.find((m) => m.slug === cat.slug) || {
          slug: cat.slug,
          title: cat.title,
          icon: "fas fa-gears"
        };
        return (
          <DivisionMarqueeRow
            key={cat.slug}
            cat={cat}
            meta={meta}
            isModalOpenRef={isModalOpenRef}
            onSelectProduct={setSelected}
          />
        );
      })}

      {selected && (
        <ProductQuickModal selection={selected} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}
